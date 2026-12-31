import SwiftUI
import UIKit

// Two-step sign-in screens. Words follow the web page (components/two-step/TwoStepPanel.tsx). No company logo here: every company sees them.
// Always drawn light with dark text, whatever the phone's setting.

/// Shown while the app finds out whether a code is needed.
struct CheckingView: View {
    var body: some View {
        ProgressView()
            .controlSize(.large)
            .tint(AppSettings.darkText)
            .accessibilityLabel("Loading")
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(TwoStepStyle.page.ignoresSafeArea())
            .environment(\.colorScheme, .light)
    }
}

enum TwoStepStyle {
    static let page = Color(hex: "#F6F5F2")
    static let border = Color(hex: "#8A877D")
    static let error = Color(hex: "#B91C1C")
}

/// Title, a card, and "Sign out" under it. Scrolls, so small phones and large text sizes work with the keyboard up.
struct TwoStepPage<Content: View>: View {
    let title: String
    var showSignOut = true
    /// A code check is running: "Sign out" waits for it.
    var busy = false
    /// The page shows a setup key or backup codes: cover it whenever the app is not in front (the app switcher keeps a picture).
    var secret = false
    @ViewBuilder var content: () -> Content
    @State private var signingOut = false
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text(title)
                    .font(.title2.weight(.bold))
                    .accessibilityAddTraits(.isHeader)

                VStack(alignment: .leading, spacing: 16) { content() }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(18)
                    .themedCard()

                if showSignOut {
                    TwoStepLink("Sign out") {
                        guard !signingOut, !busy else { return }
                        signingOut = true
                        Task {
                            await SessionGate.shared.signOut()
                            signingOut = false
                        }
                    }
                }
            }
            .frame(maxWidth: 480, alignment: .leading)
            .padding(.horizontal, 20)
            .padding(.vertical, 28)
            .frame(maxWidth: .infinity)
        }
        .foregroundColor(AppSettings.darkText)
        .background(TwoStepStyle.page.ignoresSafeArea())
        .overlay {
            if secret, scenePhase != .active { TwoStepStyle.page.ignoresSafeArea() }
        }
        .environment(\.colorScheme, .light)
    }
}

struct TwoStepText: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text)
            .font(.body)
            .foregroundColor(AppSettings.darkText)
            .fixedSize(horizontal: false, vertical: true)
    }
}

struct TwoStepErrorText: View {
    let text: String?
    var body: some View {
        if let text {
            Text(text)
                .font(.body.weight(.semibold))
                .foregroundColor(TwoStepStyle.error)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

struct TwoStepButton: View {
    let title: String
    var busy = false
    var secondary = false
    let action: () -> Void
    @ObservedObject private var theme = AppTheme.shared
    @Environment(\.isEnabled) private var isEnabled

    private var inactive: Bool { busy || !isEnabled }

    var body: some View {
        Button(action: action) {
            ZStack {
                if busy {
                    ProgressView().tint(AppTheme.disabledButtonText)
                } else {
                    Text(title)
                        .font(.headline)
                        .multilineTextAlignment(.center)
                        .foregroundColor(inactive ? AppTheme.disabledButtonText : (secondary ? AppSettings.darkText : theme.onAccent))
                }
            }
            .padding(.vertical, 12)
            .padding(.horizontal, 14)
            .frame(maxWidth: .infinity, minHeight: 50)
            .background {
                if inactive {
                    AppTheme.disabledButtonFill
                } else if secondary {
                    Color.white
                } else {
                    theme.accentGradient
                }
            }
            .cornerRadius(12)
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(secondary ? TwoStepStyle.border : .clear, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(SolidButtonStyle())
        .disabled(busy)
    }
}

struct TwoStepLink: View {
    let title: String
    let action: () -> Void
    init(_ title: String, action: @escaping () -> Void) {
        self.title = title
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.body.weight(.semibold))
                .underline()
                .foregroundColor(AppSettings.darkText)
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// Copy with a "Copied" answer. The copy stays on this phone and is wiped from the clipboard after 10 minutes.
struct TwoStepCopyButton: View {
    let title: String
    let text: String
    @State private var copied = false

    var body: some View {
        TwoStepButton(title: copied ? "Copied" : title, secondary: true) {
            UIPasteboard.general.setItems(
                [["public.utf8-plain-text": text]],
                options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(600)]
            )
            copied = true
            UIAccessibility.post(notification: .announcement, argument: "Copied")
        }
    }
}

/// The 6-digit field. Calls `onComplete` once when the sixth digit arrives (typed, pasted, or filled in by the phone).
struct TwoStepCodeField: View {
    @Binding var code: String
    /// Off on the set-up screen: the keyboard would cover the steps before the code.
    var focusNow = true
    let onComplete: () -> Void
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("6-digit code").font(.subheadline.weight(.semibold))
            TextField("", text: $code)
                .keyboardType(.numberPad)
                .textContentType(.oneTimeCode)
                .disableAutocorrection(true)
                .focused($focused)
                .font(.system(.title, design: .monospaced).weight(.semibold))
                .foregroundColor(AppSettings.darkText)
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .background(Color.white)
                .cornerRadius(12)
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(TwoStepStyle.border, lineWidth: 1))
                .accessibilityLabel("6-digit code")
                .onChange(of: code) { typed in
                    let clean = TwoStepRule.cleanCode(typed)
                    // Tidying the text runs this again with the clean value, so only that pass may submit.
                    if clean != typed { code = clean } else if clean.count == 6 { onComplete() }
                }
        }
        .onAppear {
            guard focusNow else { return }
            // Focus set during the screen change is dropped on iOS 15.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { focused = true }
        }
    }
}

// MARK: - Entering the code

struct TwoStepCodeView: View {
    @StateObject private var flow = TwoStepFlow()
    @State private var code = ""
    @State private var backupCode = ""
    @State private var useBackup = false

    var body: some View {
        TwoStepPage(title: useBackup ? "Use a backup code" : "Enter your code", busy: flow.busy) {
            if useBackup {
                TwoStepText("Type one of the backup codes you saved. Your old phone will be removed and you will set up a new one.")
                TextField("", text: $backupCode)
                    .autocapitalization(.allCharacters)
                    .disableAutocorrection(true)
                    .font(.system(.title3, design: .monospaced).weight(.semibold))
                    .foregroundColor(AppSettings.darkText)
                    .submitLabel(.go)
                    .onSubmit(submitBackup)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 14)
                    .background(Color.white)
                    .cornerRadius(12)
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(TwoStepStyle.border, lineWidth: 1))
                    .accessibilityLabel("Backup code")
                TwoStepErrorText(text: flow.error)
                TwoStepButton(title: "Use backup code", busy: flow.busy, action: submitBackup)
            } else {
                TwoStepText("Open your authenticator app and type the 6-digit code for this account.")
                TwoStepCodeField(code: $code, onComplete: submit).disabled(flow.needsStore)
                TwoStepErrorText(text: flow.error)
                TwoStepButton(title: "Continue", busy: flow.busy, action: submit)
            }

            if !flow.needsStore {
                TwoStepLink(useBackup ? "Use my authenticator app instead" : "Lost your phone? Use a backup code") {
                    guard !flow.busy else { return }
                    useBackup.toggle()
                    code = ""
                    backupCode = ""
                    flow.error = nil
                }
            }
            TwoStepText("No backup codes? Ask an owner to reset your two-step sign-in.")
        }
    }

    private func submit() {
        guard !flow.busy else { return }
        guard code.count == 6 || flow.needsStore else {
            flow.error = "Enter the 6-digit code from your app."
            return
        }
        let typed = code
        Task {
            await flow.run {
                do {
                    try await flow.verify(code: typed)
                } catch let problem as TwoStepError {
                    // A refused code is spent: clear it so the next one can be typed. Kept after a lost connection, to try again.
                    if problem.status >= 400 { code = "" }
                    throw problem
                }
                await SessionGate.shared.codePassed()
            }
        }
    }

    private func submitBackup() {
        let typed = backupCode.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !flow.busy else { return }
        guard !typed.isEmpty else {
            flow.error = "Type a backup code."
            return
        }
        Task {
            await flow.run {
                do {
                    _ = try await TwoStepAPI.post(["action": "recover", "code": typed])
                } catch let problem as TwoStepError {
                    // The first try may have worked with its answer lost on the way (a code works once): look before saying it failed.
                    if problem.status == 400 || problem.status == 0, await SessionGate.shared.afterBackupCode() { return }
                    throw problem
                }
                if await !SessionGate.shared.afterBackupCode() {
                    throw TwoStepError(status: 0, message: "Your backup code worked, but the connection dropped. Tap Use backup code again.")
                }
            }
        }
    }
}

// MARK: - Setting up an authenticator app

struct TwoStepSetUpView: View {
    let mustFinish: Bool
    /// Go straight to the key (after a backup code), without the "why" page first.
    let startNow: Bool

    private struct Key {
        let factorId: String
        let secret: String
        let link: URL?
    }

    @StateObject private var flow = TwoStepFlow()
    @State private var key: Key?
    @State private var code = ""
    @State private var showCodes = false
    @State private var noAppFound = false
    @State private var started = false

    var body: some View {
        Group {
            if showCodes {
                savedCodes
            } else if let key {
                enterKey(key)
            } else {
                intro
            }
        }
        .onAppear {
            guard startNow, !started else { return }
            started = true
            start()
        }
    }

    private var intro: some View {
        TwoStepPage(title: "Two-step sign-in", busy: flow.busy) {
            TwoStepText(startNow
                ? "Backup code used. Set up your new phone now. It takes about a minute."
                : "Your role needs two-step sign-in. Set it up now to keep using the app. It takes about a minute.")
            TwoStepText("You need an authenticator app on this phone, such as Google Authenticator, Authy or 1Password. The iPhone Passwords app works too.")
            TwoStepErrorText(text: flow.error)
            TwoStepButton(title: "Set up two-step sign-in", busy: flow.busy, action: start)
            notNow
        }
    }

    private func enterKey(_ key: Key) -> some View {
        TwoStepPage(title: "Set up your authenticator app", busy: flow.busy, secret: true) {
            TwoStepText("1. Add this account to your authenticator app.")
            if let link = key.link {
                TwoStepButton(title: "Open in authenticator app") {
                    UIApplication.shared.open(link, options: [:]) { opened in noAppFound = !opened }
                }
            }
            if noAppFound || key.link == nil {
                TwoStepErrorText(text: "No authenticator app opened. Get one from the App Store, or add the key below by hand.")
            }
            VStack(alignment: .leading, spacing: 6) {
                TwoStepText("Or copy this key and paste it into the app:")
                Text(key.secret)
                    .font(.system(.body, design: .monospaced).weight(.semibold))
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
            TwoStepCopyButton(title: "Copy key", text: key.secret)
            TwoStepText("2. Come back here and type the 6-digit code the app shows.")
            TwoStepCodeField(code: $code, focusNow: false, onComplete: { confirm(key) }).disabled(flow.needsStore)
            TwoStepErrorText(text: flow.error)
            TwoStepButton(title: flow.needsStore ? "Continue" : "Confirm", busy: flow.busy) { confirm(key) }
            notNow
        }
    }

    private var savedCodes: some View {
        TwoStepPage(title: "Save your backup codes", busy: flow.busy, secret: true) {
            if flow.backupCodes.isEmpty {
                TwoStepText("Two-step sign-in is on, but your backup codes could not be made. On a computer, open My settings, then Two-step sign-in, and tap New backup codes.")
                TwoStepButton(title: "Continue", busy: flow.busy, action: leave)
            } else {
                TwoStepText("If you lose your phone, each code lets you in once so you can set up a new one. Keep them somewhere safe, like your password manager. You will not see them again.")
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(flow.backupCodes, id: \.self) { backupCode in
                        Text(backupCode).font(.system(.body, design: .monospaced).weight(.semibold))
                    }
                }
                .textSelection(.enabled)
                TwoStepCopyButton(title: "Copy codes", text: flow.backupCodes.joined(separator: "\n"))
                TwoStepButton(title: "I saved these", busy: flow.busy, action: leave)
            }
        }
    }

    @ViewBuilder
    private var notNow: some View {
        if !mustFinish, !flow.needsStore {
            TwoStepLink("Not now") {
                Task { await flow.run { await SessionGate.shared.skipSetUp() } }
            }
        }
    }

    private func start() {
        Task {
            await flow.run {
                let reply = try await TwoStepAPI.post(["action": "enroll"])
                guard let factorId = reply.factorId, let secret = reply.secret, !secret.isEmpty else {
                    throw TwoStepError(status: 0, message: "Could not start set-up. Try again.")
                }
                key = Key(factorId: factorId, secret: secret, link: reply.uri.flatMap { URL(string: $0) })
            }
        }
    }

    private func confirm(_ key: Key) {
        guard !flow.busy else { return }
        guard code.count == 6 || flow.needsStore else {
            flow.error = "Type the 6-digit code from your authenticator app."
            return
        }
        let typed = code
        Task {
            await flow.run {
                do {
                    try await flow.verify(code: typed, factorId: key.factorId)
                } catch let problem as TwoStepError {
                    if problem.status == 404 { self.key = nil }
                    if problem.status >= 400 { code = "" }
                    throw problem
                }
                showCodes = true
            }
        }
    }

    private func leave() {
        Task { await flow.run { await SessionGate.shared.codePassed() } }
    }
}
