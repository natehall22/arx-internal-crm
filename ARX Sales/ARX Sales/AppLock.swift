import Combine
import Foundation
import LocalAuthentication
import Security
import Supabase
import SwiftUI
import UIKit

/// "Use Face ID to open the app": a lock on THIS phone in front of someone who is already signed in. It never replaces the 6-digit code,
/// and the server knows nothing about it. Off unless the person turns it on; per person, per phone; gone when they sign out.
///
/// Locked = a cover window over everything (sheets too). The screens behind it stay alive, so a half-typed door is not lost and
/// doors waiting to sync keep syncing.
@MainActor
final class AppLock: ObservableObject {
    static let shared = AppLock()

    @Published private(set) var isOn = false
    @Published private(set) var isLocked = false
    @Published private(set) var prompting = false

    private static let backgroundLimit: TimeInterval = 5 * 60

    /// Kept in the Keychain beside the sign-in, not in UserDefaults: the sign-in survives deleting and reinstalling the app, so the
    /// lock must too, or a reinstall would open the app without it.
    private static let service = "app.lock"
    private let store = KeychainLocalStorage(service: AppLock.service)
    private var userId: String?
    private var backgroundedAt: TimeInterval?
    /// One automatic prompt per lock or return to the app. After a cancel only "Try again" asks, so prompts can never loop.
    private var shouldPrompt = false
    private var covers: [ObjectIdentifier: UIWindow] = [:]
    private var observers: Set<AnyCancellable> = []

    private init() {
        observe(UIApplication.willResignActiveNotification) { $0.cover() }
        observe(UIApplication.didEnterBackgroundNotification) { $0.wentToBackground() }
        observe(UIApplication.willEnterForegroundNotification) { $0.willReturn() }
        observe(UIApplication.didBecomeActiveNotification) { $0.becameActive() }
        observe(UIScene.didActivateNotification) { $0.becameActive() }
    }

    /// Delivered on the main thread, in the same turn: iOS takes the app switcher picture right after these return.
    private func observe(_ name: Notification.Name, _ action: @escaping @MainActor (AppLock) -> Void) {
        NotificationCenter.default.publisher(for: name)
            .sink { [weak self] _ in
                MainActor.assumeIsolated {
                    if let self { action(self) }
                }
            }
            .store(in: &observers)
    }

    // MARK: - What this phone can do

    /// Off when the phone has no passcode: then there is nothing to check a person with.
    var isAvailable: Bool { LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) }

    /// "Face ID", "Touch ID", or the passcode when the phone has neither set up (or the person said no to Face ID for this app).
    var methodName: String {
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) else { return "your phone passcode" }
        switch context.biometryType {
        case .faceID: return "Face ID"
        case .touchID: return "Touch ID"
        default: return "your phone passcode"
        }
    }

    // MARK: - Sign-in and sign-out (called by SessionGate)

    /// `restored`: the app was opened with a stored sign-in (cold launch), rather than someone signing in just now.
    func signedIn(userId: String, restored: Bool) {
        self.userId = userId
        isOn = Self.marked(userId: userId)
        if isOn, restored { lock() }
    }

    /// Only a clear "not there" means off. Any other Keychain answer counts as on: a read problem must not open a locked app.
    /// Read here and not through `store`, whose errors cannot be told apart.
    private static func marked(userId: String) -> Bool {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: userId,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        return SecItemCopyMatching(query as CFDictionary, nil) != errSecItemNotFound
    }

    /// Every way a sign-in ends comes here.
    func signedOut() {
        if let userId { try? store.remove(key: userId) }
        userId = nil
        isOn = false
        isLocked = false
        uncoverWhenClear()
    }

    /// After a sign-out from the lock screen an open lead sheet is still closing: keep the cover until it is gone (2 seconds at most).
    private func uncoverWhenClear() {
        guard !covers.isEmpty else { return }
        let ours = covers.values.map { ObjectIdentifier($0) }
        Task {
            for _ in 0..<20 {
                try? await Task.sleep(nanoseconds: 100_000_000)
                let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
                let sheetOpen = windows.contains { !ours.contains(ObjectIdentifier($0)) && $0.rootViewController?.presentedViewController != nil }
                if !sheetOpen { break }
            }
            if !isLocked { uncover() }
        }
    }

    // MARK: - Turning it on and off

    private static func declinedKey(_ userId: String) -> String { "settings.appLockDeclined." + userId }

    /// Asked once after a code is passed. "Not now" is remembered for this person on this phone; the switch in Settings stays.
    var shouldOffer: Bool {
        guard let userId, !isOn, isAvailable else { return false }
        return !UserDefaults.standard.bool(forKey: Self.declinedKey(userId))
    }

    func declineOffer() {
        if let userId { UserDefaults.standard.set(true, forKey: Self.declinedKey(userId)) }
    }

    /// Both directions need a successful check. False = nothing changed.
    func set(on: Bool) async -> Bool {
        guard let userId, on != isOn else { return true }
        guard await authenticate(reason: on ? "Turn on the app lock" : "Turn off the app lock") == .passed, self.userId == userId else { return false }
        do {
            if on { try store.store(key: userId, value: Data([1])) } else { try store.remove(key: userId) }
        } catch {
            return false
        }
        isOn = on
        return true
    }

    // MARK: - Locking

    private func lock() {
        isLocked = true
        shouldPrompt = true
        cover()
        if UIApplication.shared.applicationState == .active { promptOnce() }
    }

    private func wentToBackground() {
        backgroundedAt = Self.clock()
        if isLocked { shouldPrompt = true }
        cover()
    }

    private func willReturn() {
        defer { backgroundedAt = nil }
        guard isOn, !isLocked, let since = backgroundedAt, Self.clock() - since >= Self.backgroundLimit else { return }
        lock()
    }

    private func becameActive() {
        if isLocked {
            cover()
            promptOnce()
        } else {
            uncover()
        }
    }

    /// Seconds that keep counting while the phone sleeps and do not move when someone changes the phone's date.
    private static func clock() -> TimeInterval { TimeInterval(clock_gettime_nsec_np(CLOCK_MONOTONIC)) / 1_000_000_000 }

    private func promptOnce() {
        guard shouldPrompt else { return }
        shouldPrompt = false
        Task { await unlock() }
    }

    func unlock() async {
        guard isLocked else { return }
        switch await authenticate(reason: "Open the app") {
        case .passed:
            isLocked = false
            uncover()
        case .noPasscode:
            // The phone's passcode was removed, so nobody can be checked. Never open unlocked: sign in again instead.
            await SessionGate.shared.signOut(notice: "This phone no longer has a passcode, so the app lock cannot work. Please sign in again. Anything waiting to sync is still on this phone.")
        case .notPassed:
            break
        }
    }

    private enum Outcome { case passed, notPassed, noPasscode }

    private func authenticate(reason: String) async -> Outcome {
        guard !prompting else { return .notPassed }
        prompting = true
        defer { prompting = false }
        // Face ID or Touch ID, with the phone passcode as the fallback. Works with no signal.
        let context = LAContext()
        var problem: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &problem) else {
            return problem?.code == LAError.Code.passcodeNotSet.rawValue ? .noPasscode : .notPassed
        }
        let error: Error? = await withCheckedContinuation { continuation in
            context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, error in
                continuation.resume(returning: ok ? nil : (error ?? LAError(.authenticationFailed)))
            }
        }
        guard let error else { return .passed }
        return (error as NSError).code == LAError.Code.passcodeNotSet.rawValue ? .noPasscode : .notPassed
    }

    // MARK: - The cover

    /// Hides the app in the app switcher and while locked. Does nothing for people who have not turned the lock on.
    private func cover() {
        guard isOn else { return }
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes where covers[ObjectIdentifier(scene)] == nil {
            scene.windows.forEach { $0.endEditing(true) }
            let window = UIWindow(windowScene: scene)
            window.windowLevel = .alert + 1
            window.overrideUserInterfaceStyle = .light
            let host = UIHostingController(rootView: AppLockView())
            host.view.accessibilityViewIsModal = true
            window.rootViewController = host
            window.isHidden = false
            window.layoutIfNeeded()
            covers[ObjectIdentifier(scene)] = window
        }
    }

    private func uncover() {
        covers.values.forEach { $0.isHidden = true }
        covers = [:]
    }
}

// MARK: - Screens

/// On the cover window. Not locked (just hiding the app in the app switcher) = only the lock picture.
private struct AppLockView: View {
    @ObservedObject private var lock = AppLock.shared
    @State private var askSignOut = false
    @State private var signingOut = false

    var body: some View {
        ScrollView {
            VStack(spacing: 18) {
                Image(systemName: "lock.fill")
                    .font(.system(size: 44, weight: .semibold))
                    .foregroundColor(AppSettings.darkText)
                    .accessibilityHidden(true)
                    .padding(.top, 120)

                if lock.isLocked {
                    Text("The app is locked")
                        .font(.title2.weight(.bold))
                        .accessibilityAddTraits(.isHeader)
                    Text("Use \(lock.methodName) to open it.")
                        .font(.body)
                        .multilineTextAlignment(.center)
                    TwoStepButton(title: "Try again", busy: lock.prompting || signingOut) {
                        Task { await lock.unlock() }
                    }
                    TwoStepButton(title: "Sign out", secondary: true) { askSignOut = true }
                }
            }
            .foregroundColor(AppSettings.darkText)
            .frame(maxWidth: 420)
            .padding(.horizontal, 28)
            .padding(.bottom, 28)
            .frame(maxWidth: .infinity)
        }
        .background(TwoStepStyle.page.ignoresSafeArea())
        .environment(\.colorScheme, .light)
        .alert("Sign out?", isPresented: $askSignOut) {
            Button("Sign out", role: .destructive) {
                guard !signingOut else { return }
                signingOut = true
                Task {
                    await SessionGate.shared.signOut()
                    signingOut = false
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("You need a signal to sign in again. Anything waiting to sync stays on this phone.")
        }
    }
}

/// Asked once, right after a code is passed.
struct AppLockOfferView: View {
    private let method = AppLock.shared.methodName
    @State private var busy = false

    var body: some View {
        TwoStepPage(title: "Use \(method) to open the app?", showSignOut: false) {
            TwoStepText("The app locks when you close it, or after 5 minutes in the background, so nobody else can open it on your phone. You can change this in the app's settings.")
            TwoStepButton(title: "Use \(method)", busy: busy) {
                busy = true
                Task {
                    if await AppLock.shared.set(on: true) { await SessionGate.shared.offerAnswered() }
                    busy = false
                }
            }
            TwoStepLink("Not now") {
                guard !busy else { return }
                busy = true
                AppLock.shared.declineOffer()
                Task { await SessionGate.shared.offerAnswered() }
            }
        }
    }
}

/// The switch in Settings. Not shown on a phone without a passcode.
struct AppLockSettingsSection: View {
    @ObservedObject private var lock = AppLock.shared

    var body: some View {
        if lock.isAvailable {
            Section {
                Toggle("Use \(lock.methodName) to open the app", isOn: Binding(
                    get: { lock.isOn },
                    set: { on in Task { _ = await lock.set(on: on) } }
                ))
                .disabled(lock.prompting)
            } header: {
                Text("App lock")
            } footer: {
                Text("Locks when you close the app, or after 5 minutes in the background.")
                    .foregroundColor(.primary)
            }
        }
    }
}
