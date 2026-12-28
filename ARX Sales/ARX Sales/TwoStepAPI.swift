import Combine
import Foundation
import Supabase

struct TwoStepError: Error {
    let status: Int
    let message: String
}

/// `/api/auth/mfa` with the app's own token (the same route the web page uses). It answers before two-step is passed; nothing else does.
enum TwoStepAPI {
    struct Reply: Decodable {
        struct Tokens: Decodable {
            let access_token: String
            let refresh_token: String
        }

        let error: String?
        let need: String?
        let factorId: String?
        let uri: String?
        let secret: String?
        let backupCodes: [String]?
        let session: Tokens?
    }

    private static let path = "/api/auth/mfa"

    /// A 401 here can be a dead sign-in: when a person passes two-step anywhere, Supabase deletes their other sign-ins that have not.
    /// Refreshing the token tells the two apart, once: a dead sign-in is removed from the phone by the SDK, a live one is asked again.
    static func status() async -> TwoStepAnswer {
        let first = await askOnce()
        guard first == .refused else { return first }
        do {
            _ = try await supabase.auth.refreshSession()
        } catch {
            return supabase.auth.currentSession == nil ? .signedOut : .noAnswer
        }
        return await askOnce()
    }

    private static func askOnce() async -> TwoStepAnswer {
        do {
            let reply = try await call(nil, timeout: 10)
            return reply.need.map { .need($0) } ?? .noAnswer
        } catch let error as TwoStepError where error.status == 401 {
            return supabase.auth.currentSession == nil ? .signedOut : .refused
        } catch {
            return .noAnswer
        }
    }

    static func post(_ body: [String: String]) async throws -> Reply {
        try await call(body, timeout: 20)
    }

    private static func call(_ body: [String: String]?, timeout: TimeInterval) async throws -> Reply {
        guard let token = await APIClient.bearerToken() else {
            throw supabase.auth.currentSession == nil
                ? TwoStepError(status: 401, message: "Please sign in again.")
                : TwoStepError(status: 0, message: "No connection. Try again.")
        }
        var req = URLRequest(url: URL(string: APIClient.baseURL + path)!)
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.cachePolicy = .reloadIgnoringLocalCacheData
        req.timeoutInterval = timeout
        if let body {
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONEncoder().encode(body)
        }
        guard let (data, response) = try? await APIClient.send(req) else {
            throw TwoStepError(status: 0, message: "No connection. Try again.")
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let reply = try? JSONDecoder().decode(Reply.self, from: data)
        if status == 401 { throw TwoStepError(status: 401, message: "Could not check your sign-in. Sign out, then sign in again.") }
        guard status < 400, let reply else {
            throw TwoStepError(status: status, message: reply?.error ?? "Something went wrong. Try again.")
        }
        return reply
    }
}

/// One code check, shared by the code screen and the set-up screen: one tap at a time, then the passed session is stored.
@MainActor
final class TwoStepFlow: ObservableObject {
    @Published private(set) var busy = false
    @Published var error: String?
    /// The code was right but the passed session is not stored yet (the signal dropped in between). Continue stores it; no new code.
    @Published private(set) var needsStore = false
    private(set) var backupCodes: [String] = []

    /// A code was sent and the connection dropped before the answer, so it may have been right. If it was, the refresh token on this phone
    /// is already used up, and refreshing with it could end the sign-in.
    private var answerLost = false

    private var tokens: TwoStepAPI.Reply.Tokens? { didSet { needsStore = tokens != nil } }

    /// Runs one step; a second tap while it runs does nothing.
    func run(_ step: () async throws -> Void) async {
        guard !busy else { return }
        busy = true
        error = nil
        do {
            try await step()
        } catch let problem as TwoStepError {
            error = problem.message
            if problem.status == 401 { await SessionGate.shared.checkSignIn() }
        } catch {
            self.error = "No connection. Try again."
        }
        busy = false
    }

    /// Checks the code and stores the passed session. Throws with the server's words.
    ///
    /// Passing a code makes Supabase replace the refresh token, and using the old one afterwards ends the sign-in. So no refresh may run
    /// across the check: wait for any question in the air, pause the SDK's timer, and refresh first when the token has under
    /// 2.5 minutes left (the SDK refreshes by itself from 2 minutes down). From then on nothing has a reason to refresh. If the answer
    /// is lost, the timer stays paused and the next code goes out with the same token, which is good for the rest of its hour.
    func verify(code: String, factorId: String? = nil) async throws {
        if tokens == nil {
            await SessionGate.shared.settle()
            await supabase.auth.stopAutoRefresh()
            do {
                if let session = supabase.auth.currentSession, session.expiresAt - Date().timeIntervalSince1970 < (answerLost ? 30 : 150) {
                    _ = try await supabase.auth.refreshSession()
                }
                var body = ["action": "verify", "code": code]
                if let factorId { body["factorId"] = factorId }
                let reply: TwoStepAPI.Reply
                do {
                    reply = try await TwoStepAPI.post(body)
                } catch let problem as TwoStepError {
                    if problem.status == 0 || problem.status >= 500 { answerLost = true }
                    throw problem
                }
                answerLost = false
                backupCodes = reply.backupCodes ?? []
                tokens = reply.session
            } catch {
                if !answerLost { await supabase.auth.startAutoRefresh() }
                if supabase.auth.currentSession == nil { throw TwoStepError(status: 401, message: "Please sign in again.") }
                throw error
            }
        }
        let stored = await store()
        await supabase.auth.startAutoRefresh()
        if !stored { throw TwoStepError(status: 0, message: "Your code was right, but the connection dropped. Tap Continue.") }
    }

    private func store() async -> Bool {
        guard let tokens else { return false }
        for attempt in 0..<3 {
            if attempt > 0 { try? await Task.sleep(nanoseconds: 1_000_000_000) }
            // Reads the user, saves to the Keychain, then sends .signedIn (SessionGate ignores it while a two-step screen is up).
            if (try? await supabase.auth.setSession(accessToken: tokens.access_token, refreshToken: tokens.refresh_token)) != nil {
                self.tokens = nil
                return true
            }
        }
        return false
    }
}
