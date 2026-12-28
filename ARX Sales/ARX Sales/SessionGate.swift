import Combine
import Foundation
import Supabase
import SwiftUI

/// The ONE door into the app: signed in, two-step passed, then the main screens. Nothing that needs a passed session (offline queue,
/// push, data loads) starts before `enter()`. Rules: `TwoStepRule`; server: lib/mfa.ts, docs/rules/access-and-permissions.md.
@MainActor
final class SessionGate: ObservableObject {
    static let shared = SessionGate()

    enum Phase: Equatable {
        case checking
        case signedOut
        case code
        /// `mustFinish` false = "Not now" is offered (after a backup code, for someone whose company does not require set-up here).
        case setUp(mustFinish: Bool, startNow: Bool)
        /// "Use Face ID to open the app?", asked once after a passed code.
        case offerLock
        case main
    }

    @Published private(set) var phase: Phase = .checking
    /// Why the sign-in screen came up by itself; cleared by the next sign-in.
    @Published private(set) var signInNotice: String?

    /// True only while the main screens are open. The offline queue sends nothing otherwise.
    var isOpen: Bool { phase == .main }

    /// How long a launch or sign-in waits for the server before the phone decides for itself.
    private static let checkSeconds: Double = 5
    /// A 401 asks the server about two-step at most this often, so a route that always answers 401 can never loop.
    private static let recheckSeconds: TimeInterval = 60

    private var started = false
    /// Who is signed in, or nil. Doors are tagged with it at the tap.
    private(set) var userId: String?
    /// Bumped on every sign-in and sign-out; an answer for an older one is dropped.
    private var generation = 0
    private var askTask: Task<TwoStepAnswer, Never>?
    private var lastRecheck: (at: Date, answer: TwoStepAnswer)?
    private var foreground: AnyCancellable?

    private init() {}

    // MARK: - Launch and auth events

    /// Called by every app window; only the first call does anything.
    func start() {
        guard !started else { return }
        started = true
        // The stored session itself, not the SDK's first event: that event waits for a token refresh, which with bad signal takes
        // a minute and then reports "no session" to someone who is signed in.
        if let session = supabase.auth.currentSession {
            begin(session, restored: true)
        } else {
            phase = .signedOut
        }
        foreground = NotificationCenter.default.publisher(for: UIApplication.willEnterForegroundNotification)
            .sink { [weak self] _ in
                Task { @MainActor in await self?.cameToForeground() }
            }
        Task {
            for await state in supabase.auth.authStateChanges {
                await handle(state.event, state.session)
            }
        }
    }

    private func handle(_ event: AuthChangeEvent, _ session: Session?) async {
        switch event {
        case .signedIn:
            guard let session else { return }
            // `setSession` after a passed code also sends .signedIn: the two-step screens decide when that person goes in.
            if Self.id(of: session) == userId, phase != .signedOut { return }
            begin(session, restored: false)
        case .tokenRefreshed:
            if let session, phase == .main, Self.id(of: session) == userId {
                await OfflineLeadQueueBridge.shared.configure(forUserId: userId)
                // The queue stops when there is no usable token; this is one of the events that starts it again.
                Task { await OfflineLeadQueueBridge.shared.flushNow() }
            }
        case .signedOut, .userDeleted:
            await sessionEnded()
        case .initialSession, .userUpdated, .passwordRecovery, .mfaChallengeVerified:
            break
        }
    }

    private static func id(of session: Session) -> String { session.user.id.uuidString.lowercased() }

    private func begin(_ session: Session, restored: Bool) {
        generation += 1
        let mine = generation
        let id = Self.id(of: session)
        userId = id
        askTask = nil
        lastRecheck = nil
        signInNotice = nil
        AppTheme.shared.loadCached(userId: id)
        AppLock.shared.signedIn(userId: id, restored: restored)
        phase = .checking
        Task {
            // A passed session is always fine on the server (`mfaDecision`), so there is nothing to ask or wait for.
            if TwoStepRule.isPassed(accessToken: session.accessToken) {
                await enter()
                return
            }
            if restored, !Self.hasApp(session) {
                // Nearly every rep: no authenticator app, so no code. Open at once and check behind the screens.
                await enter()
                guard mine == generation else { return }
                await showLate(await ask(), mine)
                return
            }
            let answer = await firstAnswer(within: Self.checkSeconds) { await self.ask() }
            guard mine == generation else { return }
            await show(answer ?? .noAnswer)
            if answer == nil {
                // Too slow to wait for: they are in (or on the code screen) by the phone's own rule. Correct it when the answer comes.
                await showLate(await ask(), mine)
            }
        }
    }

    private func showLate(_ answer: TwoStepAnswer, _ mine: Int) async {
        guard mine == generation, answer != .noAnswer, answer != .refused else { return }
        await show(answer)
    }

    private static func hasApp(_ session: Session?) -> Bool {
        session?.user.factors?.contains { $0.status == .verified } ?? false
    }

    private func enter() async {
        let mine = generation
        guard let userId else { return }
        await OfflineLeadQueueBridge.shared.configure(forUserId: userId)
        guard mine == generation else { return }
        lastRecheck = nil
        signInNotice = nil
        phase = .main
        // Not awaited: a slow request must not hold up the screens.
        Task { await OrgConfig.refresh() }
        Task { await OfflineLeadQueueBridge.shared.flushNow() }
        // Push permission only after sign-in (never unexplained cold-launch prompt).
        PushManager.shared.requestAuthorizationAfterSignIn()
        // Paused during a code check whose answer was lost (TwoStepFlow.verify).
        await supabase.auth.startAutoRefresh()
    }

    /// Doors waiting in the offline queue stay in this person's file on the phone and are sent after their next sign-in.
    private func sessionEnded() async {
        generation += 1
        userId = nil
        askTask = nil
        phase = .signedOut
        AppLock.shared.signedOut()
        await PushManager.shared.unregisterOnSignOut()
        SisuContestsModel.clearCaches()
        // Someone may have signed in while the push token was being removed.
        if userId == nil { await OfflineLeadQueueBridge.shared.configure(forUserId: nil) }
    }

    // MARK: - Asking the server

    private func show(_ answer: TwoStepAnswer) async {
        let session = supabase.auth.currentSession
        let passed = TwoStepRule.isPassed(accessToken: session?.accessToken)
        switch TwoStepRule.screen(answer: answer, passed: passed, hasApp: Self.hasApp(session)) {
        case .main:
            if phase != .main { await enter() }
        case .code:
            phase = .code
        case .setUp:
            phase = .setUp(mustFinish: true, startNow: false)
        case .signIn:
            if phase != .signedOut { await sessionEnded() }
        }
    }

    /// One question at a time; whoever asks meanwhile gets the same answer.
    private func ask() async -> TwoStepAnswer {
        if let askTask { return await askTask.value }
        let task = Task { await TwoStepAPI.status() }
        askTask = task
        let answer = await task.value
        if askTask == task { askTask = nil }
        if answer == .signedOut {
            signInNotice = "You were signed out. Please sign in again. Anything waiting to sync is still on this phone."
        }
        return answer
    }

    /// Every request goes through `APIClient.send`, which reports a 401 here. Most routes answer a bare 401 with no reason, so ask
    /// the two-step route once: the person may have turned two-step on from a computer.
    func sawUnauthorized() {
        guard phase == .main else { return }
        Task { _ = await recheck() }
    }

    /// Asks why the server said 401 and shows the screen that follows. Repeats within a minute get the last answer.
    func recheck() async -> TwoStepAnswer {
        if let last = lastRecheck, Date().timeIntervalSince(last.at) < Self.recheckSeconds { return last.answer }
        let mine = generation
        let answer = await ask()
        guard mine == generation else { return .signedOut }
        if answer != .noAnswer { lastRecheck = (Date(), answer) }
        await show(answer)
        return answer
    }

    private func cameToForeground() async {
        switch phase {
        case .main:
            if !TwoStepRule.isPassed(accessToken: supabase.auth.currentSession?.accessToken) { _ = await recheck() }
            if isOpen { await OfflineLeadQueueBridge.shared.flushNow() }
        case .code:
            // An owner may have reset their two-step meanwhile. Coming back from the authenticator app must not disturb the screen.
            let mine = generation
            let answer = await ask()
            guard mine == generation, phase == .code, answer != .need("challenge"), answer != .noAnswer, answer != .refused else { return }
            await show(answer)
        case .checking, .signedOut, .setUp, .offerLock:
            break
        }
    }

    // MARK: - For the two-step screens

    /// Wait out a question already in the air: it may refresh the token, which must not overlap a code check.
    func settle() async {
        if let askTask { _ = await askTask.value }
    }

    /// The code was right and the passed session is stored.
    func codePassed() async {
        if AppLock.shared.shouldOffer {
            phase = .offerLock
        } else {
            await enter()
        }
    }

    func offerAnswered() async {
        await enter()
    }

    /// A backup code removed the old authenticator app. False = the app is still there.
    func afterBackupCode() async -> Bool {
        switch await ask() {
        case .need("challenge"), .noAnswer, .refused:
            return false
        case .signedOut:
            await show(.signedOut)
            return true
        case .need(let need):
            phase = .setUp(mustFinish: need == "enroll", startNow: true)
            return true
        }
    }

    /// The server answered 401 to a two-step call: find out whether this sign-in still exists.
    func checkSignIn() async {
        if await ask() == .signedOut { await show(.signedOut) }
    }

    /// "Not now" on a set-up that is not required.
    func skipSetUp() async {
        await enter()
    }

    /// This phone only. The push token is removed first, while there is still a sign-in to remove it with. Both steps can take a while
    /// on bad signal, so each time check that nobody else has signed in since.
    func signOut(notice: String? = nil) async {
        let mine = generation
        await PushManager.shared.unregisterOnSignOut()
        guard mine == generation else { return }
        try? await supabase.auth.signOut(scope: .local)
        if mine == generation { await sessionEnded() }
        if let notice, phase == .signedOut { signInNotice = notice }
    }
}
