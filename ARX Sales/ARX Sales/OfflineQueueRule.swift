import Foundation

/// What the offline queue does with a door after a failed send. Pure, no app imports (checked by `ARX Sales/LogicTests`).
///
/// `POST /api/canvass/lead` answers 500 for EVERY failure, a missing sign-in and an unpassed two-step included, and older app builds
/// depend on that (they keep a door on 500 and give up on 401). So a 500 says nothing about the door until the two-step route has
/// said this sign-in is fine.
nonisolated enum OfflineQueueRule {
    enum Next: Equatable, Sendable {
        /// Not the door's fault: leave it untouched and stop. SessionGate starts the queue again (sign-in, code passed, token refreshed,
        /// back in the foreground).
        case stop
        /// Nobody knows yet (the server did not answer the question either): leave it untouched and try again shortly.
        case wait
        /// Count the attempt and try again after this many seconds.
        case retry(seconds: Double)
        /// Count the attempt and show "Needs attention".
        case needsAttention
    }

    /// Statuses that may be about the sign-in rather than the door.
    static func mayBeSignIn(status: Int) -> Bool { status == 401 || status >= 500 }

    /// Statuses a new save goes to the queue for, instead of failing in front of the rep.
    static func keepsNewDoor(status: Int) -> Bool { mayBeSignIn(status: status) }

    /// - why: the two-step route's answer. appOpen: the main screens are still up after it. attempts: counting this one.
    static func after(status: Int, why: TwoStepAnswer, appOpen: Bool, attempts: Int) -> Next {
        guard mayBeSignIn(status: status) else { return .needsAttention }
        guard appOpen else { return .stop }
        switch why {
        case .need("ok"), .refused:
            if status == 401 { return attempts >= 3 ? .needsAttention : .retry(seconds: 2) }
            return afterNoSignal(attempts: attempts)
        case .noAnswer: return .wait
        case .need, .signedOut: return .stop
        }
    }

    /// The send itself did not get through.
    static func afterNoSignal(attempts: Int) -> Next {
        attempts >= 10 ? .needsAttention : .retry(seconds: min(pow(2, Double(attempts)), 120))
    }
}
