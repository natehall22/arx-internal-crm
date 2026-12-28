import Foundation

/// What `GET /api/auth/mfa` told the app.
nonisolated enum TwoStepAnswer: Equatable, Sendable {
    /// The server's `need`: "ok" | "challenge" | "enroll" (lib/mfa.ts `mfaDecision`; it already lets the app defer set-up when the
    /// company allows that, so "enroll" here always means "must set up now").
    case need(String)
    /// 401 even with a fresh token: the server refuses this person for a reason that is not two-step.
    case refused
    /// The sign-in no longer exists on the server and has been removed from the phone.
    case signedOut
    /// No signal, a timeout, or the server is down.
    case noAnswer
}

nonisolated enum TwoStepScreen: Equatable, Sendable {
    case main, code, setUp, signIn
}

/// Which screen to show. Pure, no app imports: `ARX Sales/LogicTests/main.swift` compiles this file on its own and checks the table.
nonisolated enum TwoStepRule {
    /// - passed: the stored token is aal2. hasApp: the stored user already has an authenticator app.
    ///
    /// With no answer (offline) the phone decides. Letting someone in is safe when they have passed the code or have no app: the server
    /// checks every request itself, so all the app can show is what this phone saved for this same person, and a canvasser must be able
    /// to keep saving doors. Someone who has an app and has not entered the code stays on the code screen, signal or not.
    static func screen(answer: TwoStepAnswer, passed: Bool, hasApp: Bool) -> TwoStepScreen {
        switch answer {
        case .need("ok"): return .main
        case .need("challenge"): return .code
        case .need("enroll"): return .setUp
        case .signedOut: return .signIn
        case .need, .refused, .noAnswer: return passed || !hasApp ? .main : .code
        }
    }

    /// The token's `aal` claim, read on the phone only to choose a screen (the server never takes the app's word for it).
    static func isPassed(accessToken: String?) -> Bool { claims(accessToken)["aal"] as? String == "aal2" }

    /// Whose token it is, as the lower-case id the server uses.
    static func userId(accessToken: String?) -> String? { (claims(accessToken)["sub"] as? String)?.lowercased() }

    private static func claims(_ accessToken: String?) -> [String: Any] {
        let parts = (accessToken ?? "").split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 3 else { return [:] }
        var payload = String(parts[1]).replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        payload += String(repeating: "=", count: (4 - payload.count % 4) % 4)
        guard let data = Data(base64Encoded: payload) else { return [:] }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    }

    /// Digits only, at most six ("123 456" pasted from an app works).
    static func cleanCode(_ typed: String) -> String {
        String(typed.filter { $0.isASCII && $0.isNumber }.prefix(6))
    }
}
