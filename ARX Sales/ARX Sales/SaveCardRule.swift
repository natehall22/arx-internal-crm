import Foundation

/// What the "Save a card for payment" step shows for the server's answer. Pure, no app imports (checked by `ARX Sales/LogicTests`).
/// The server decides (lib/door-sale-card.ts); the phone never learns which card it is.
nonisolated enum SaveCardRule {
    enum Screen: Equatable, Sendable {
        case checking
        case ask
        case saved
        /// The customer already has a card on automatic payments.
        case onFile
        /// The work is done, the sale was cancelled, or its 24 hours are over.
        case closed
        case notOffered
    }

    /// A saved card stays saved: an older check that lands late cannot bring the code back.
    static func next(state: String, now: Screen) -> Screen {
        if now == .saved { return .saved }
        switch state {
        case "ask": return .ask
        case "saved": return .saved
        case "on_file": return .onFile
        case "closed": return .closed
        default: return .notOffered
        }
    }

    /// A refused check: nil = keep the screen and say it could not be checked (signal, sign-in, server trouble).
    static func refused(status: Int, now: Screen) -> Screen? {
        guard status == 403 || status == 404 else { return nil }
        return now == .saved ? .saved : now == .checking ? .notOffered : .closed
    }
}
