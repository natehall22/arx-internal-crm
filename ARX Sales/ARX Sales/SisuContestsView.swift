import Combine
import SwiftUI

// MARK: - Models
// Mirror app/api/sisu/contests (GET list + GET [id]) and app/api/sisu/store (GET + POST).
// Server shapes: lib/sisu-contests-db.ts (ContestListItem, ContestBoard) and lib/sisu-store-db.ts (loadStore).
// Everything the app does not show is simply not decoded.

/// `GET /api/sisu/contests` → `{ available, message?, contests }`. When contests are not switched on the server answers
/// `available: false` with a message (and, if the company's incentives switch is off, HTTP 403).
struct SisuContestListResponse: Codable {
    let available: Bool
    let message: String?
    let contests: [SisuContestListItem]?
}

struct SisuContestListItem: Codable, Identifiable {
    let id: String
    let name: String
    let formatLabel: String
    let metricLabel: String
    let startsAt: String
    let endsAt: String
    /// "upcoming" | "live" | "ended" | "settled" | "cancelled"
    let phase: String
    let entered: Bool
    let entrants: Int
}

struct SisuContestBoardRow: Codable, Identifiable {
    let userId: String
    let name: String
    let rank: Int
    let value: Double
    let place: Int?
    let isMe: Bool
    let team: String?
    var id: String { userId }
}

struct SisuContestReward: Codable {
    let place: Int
    let label: String
}

struct SisuContestBoard: Codable {
    let id: String
    let name: String
    let phase: String
    let startsAt: String
    let endsAt: String
    let valueLabel: String
    let rows: [SisuContestBoardRow]
    let rewards: [SisuContestReward]
    let myReward: String?
}

/// `GET /api/sisu/contests/[id]` → `{ available, message?, board? }`.
struct SisuContestBoardResponse: Codable {
    let available: Bool
    let message: String?
    let board: SisuContestBoard?
}

struct SisuPoints: Codable {
    let balance: Int
    let held: Int
    let available: Int
}

struct SisuStoreItem: Codable, Identifiable {
    let id: String
    let name: String
    let points: Int
    let active: Bool
}

struct SisuRedemption: Codable, Identifiable {
    let id: String
    let item_name: String
    let points: Int
    /// "requested" | "approved" | "handed_out" | "declined" | "cancelled"
    let status: String
    let requested_at: String

    var statusLabel: String {
        switch status {
        case "requested": return "Waiting for approval"
        case "approved": return "Approved"
        case "handed_out": return "Handed out"
        case "declined": return "Declined"
        case "cancelled": return "Cancelled"
        default: return status.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }
}

/// `GET /api/sisu/store` → items, my points and my last 20 requests (plus owner-only fields the app ignores).
struct SisuStoreResponse: Codable {
    let available: Bool
    let message: String?
    let items: [SisuStoreItem]?
    let mine: [SisuRedemption]?
    let points: SisuPoints?
}

// MARK: - API

extension APIClient {
    /// Raw JSON so the same bytes can be cached for offline; decode with `JSONDecoder`.
    static func sisuContestsData() async throws -> Data {
        try await request(path: "/api/sisu/contests")
    }

    static func sisuContestBoardData(id: String) async throws -> Data {
        try await request(path: "/api/sisu/contests/\(id)")
    }

    static func sisuStoreData() async throws -> Data {
        try await request(path: "/api/sisu/store")
    }

    /// POST /api/sisu/store `{ action: "request", itemId, requestKey }`. The same `requestKey` always answers with the same
    /// request (a retry after a lost answer never makes a second one). Refusals (not enough points, prize gone) come back as
    /// `APIError.serverMessage` with the server's own words.
    static func sisuRequestPrize(itemId: String, requestKey: String) async throws {
        struct Body: Encodable {
            let action: String
            let itemId: String
            let requestKey: String
        }
        _ = try await post(path: "/api/sisu/store", body: Body(action: "request", itemId: itemId, requestKey: requestKey), timeout: 20, surfaceServerError: true)
    }
}

// MARK: - Model (load, cache, request)

@MainActor
final class SisuContestsModel: ObservableObject {
    @Published var contests: [SisuContestListItem] = []
    @Published var boards: [String: SisuContestBoard] = [:]
    @Published var store: SisuStoreResponse?
    /// False when the company's incentives switch is off (HTTP 403): the whole section hides.
    @Published var featureOn = true
    /// Server said contests are not switched on yet (`available: false`).
    @Published var unavailableMessage: String?
    /// Showing saved data because the network failed.
    @Published var isOffline = false
    /// A non-network failure (server error, unreadable answer): shown inline for this section only; Request stays usable.
    @Published var sectionError: String?
    @Published var hasLoaded = false
    /// One prize request at a time: set before the network call, so a second tap does nothing.
    @Published var requestingItemId: String?
    /// One key per prize item per attempt: kept after a timeout / lost connection so a re-tap is the SAME request to the
    /// server; dropped once the request is confirmed or the server definitely refused it.
    private var pendingKeys: [String: String] = [:]

    private let decoder = JSONDecoder()

    private static let cachePrefix = "sisu.cache."

    /// Nil without a signed-in user id: nothing is cached for "nobody" (a shared phone must never show another person's data).
    private func cacheKey(_ name: String, userId: String?) -> String? {
        guard let userId, !userId.isEmpty else { return nil }
        return Self.cachePrefix + userId + "." + name
    }

    private func save(_ data: Data, _ name: String, userId: String?) {
        guard let key = cacheKey(name, userId: userId) else { return }
        UserDefaults.standard.set(data, forKey: key)
    }

    private func cached(_ name: String, userId: String?) -> Data? {
        guard let key = cacheKey(name, userId: userId) else { return nil }
        return UserDefaults.standard.data(forKey: key)
    }

    /// Sign-out: drop every saved Sisu answer.
    static func clearCaches() {
        for key in UserDefaults.standard.dictionaryRepresentation().keys where key.hasPrefix(cachePrefix) {
            UserDefaults.standard.removeObject(forKey: key)
        }
    }

    /// Only "the phone can't reach the server" counts as offline.
    private static func isConnectivity(_ error: Error) -> Bool {
        guard let u = error as? URLError else { return false }
        switch u.code {
        case .notConnectedToInternet, .networkConnectionLost, .timedOut, .cannotConnectToHost, .cannotFindHost, .dataNotAllowed:
            return true
        default:
            return false
        }
    }

    func load(userId: String?) async {
        var failedNetwork = false
        var failedOther = false

        // Contests list
        do {
            let data = try await APIClient.sisuContestsData()
            let list = try decoder.decode(SisuContestListResponse.self, from: data)
            featureOn = true
            if list.available {
                unavailableMessage = nil
                contests = list.contests ?? []
                save(data, "list", userId: userId)
            } else {
                unavailableMessage = list.message
                contests = []
            }
        } catch {
            if case APIError.httpError(let code) = error, code == 403 {
                featureOn = false
                hasLoaded = true
                return
            }
            if Self.isConnectivity(error) { failedNetwork = true } else { failedOther = true }
            if let data = cached("list", userId: userId), let list = try? decoder.decode(SisuContestListResponse.self, from: data), list.available {
                contests = list.contests ?? []
            }
        }

        // Standings for what is running (upcoming contests have no standings yet).
        for c in contests where c.phase == "live" {
            do {
                let data = try await APIClient.sisuContestBoardData(id: c.id)
                let r = try decoder.decode(SisuContestBoardResponse.self, from: data)
                if let board = r.board {
                    boards[c.id] = board
                    save(data, "board.\(c.id)", userId: userId)
                }
            } catch {
                if Self.isConnectivity(error) { failedNetwork = true } else { failedOther = true }
                if boards[c.id] == nil, let data = cached("board.\(c.id)", userId: userId),
                   let r = try? decoder.decode(SisuContestBoardResponse.self, from: data), let board = r.board {
                    boards[c.id] = board
                }
            }
        }

        // Points + prize store
        do {
            let data = try await APIClient.sisuStoreData()
            let s = try decoder.decode(SisuStoreResponse.self, from: data)
            store = s.available ? s : nil
            if s.available { save(data, "store", userId: userId) }
        } catch {
            if Self.isConnectivity(error) { failedNetwork = true } else { failedOther = true }
            if store == nil, let data = cached("store", userId: userId), let s = try? decoder.decode(SisuStoreResponse.self, from: data), s.available {
                store = s
            }
        }

        isOffline = failedNetwork
        sectionError = (failedOther && !failedNetwork) ? "Some contest or prize info could not load. Pull down to try again." : nil
        hasLoaded = true
    }

    /// Returns a message to show (success or refusal). Nil when a request is already running.
    /// One key per tap of "Request" in the confirm sheet: the server answers a repeated key with the same request.
    func requestPrize(_ item: SisuStoreItem, userId: String?) async -> String? {
        guard requestingItemId == nil else { return nil }
        requestingItemId = item.id
        defer { requestingItemId = nil }
        let key = pendingKeys[item.id] ?? UUID().uuidString
        pendingKeys[item.id] = key
        let before = openCount(for: item.name)
        do {
            try await APIClient.sisuRequestPrize(itemId: item.id, requestKey: key)
            pendingKeys[item.id] = nil
            await load(userId: userId)
            return "Requested \(item.name). You will get a notification when it is approved."
        } catch let urlError as URLError {
            if urlError.code == .timedOut || urlError.code == .networkConnectionLost {
                // The answer may have been lost after the server saved it: look before saying anything.
                await load(userId: userId)
                if !isOffline, openCount(for: item.name) > before {
                    pendingKeys[item.id] = nil
                    return "Requested \(item.name). You will get a notification when it is approved."
                }
                return "Checking… could not confirm that the request went through. Look under My prize requests before trying again."
            }
            if Self.isConnectivity(urlError) {
                return "No connection. Your request was not sent. Try again when you are back online."
            }
            return "Could not send the request. Try again."
        } catch {
            // The server answered with a refusal (not enough points, prize gone): this attempt is over.
            pendingKeys[item.id] = nil
            return error.localizedDescription
        }
    }

    private func openCount(for itemName: String) -> Int {
        (store?.mine ?? []).filter { $0.item_name == itemName && ($0.status == "requested" || $0.status == "approved") }.count
    }
}

// MARK: - Section (used inside SisuView)

struct SisuContestsSection: View {
    @ObservedObject var model: SisuContestsModel
    let currentUserId: String?

    @ObservedObject private var theme = AppTheme.shared
    @Environment(\.colorScheme) private var colorScheme
    @State private var pendingItem: SisuStoreItem?
    @State private var showConfirm = false
    @State private var resultMessage: String?
    @State private var showResult = false

    private var shownContests: [SisuContestListItem] {
        model.contests.filter { $0.phase == "live" || $0.phase == "upcoming" }
    }

    var body: some View {
        if model.featureOn {
            VStack(spacing: 20) {
                if model.isOffline && (model.hasLoaded) && (!shownContests.isEmpty || model.store != nil) {
                    Label("Offline — showing your last saved contests and points.", systemImage: "wifi.slash")
                        .font(.caption.weight(.semibold))
                        .foregroundColor(AppSettings.darkText)
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color(hex: "#FEF3C7"))
                        .cornerRadius(10)
                        .padding(.horizontal)
                }
                if let err = model.sectionError {
                    Text(err)
                        .font(.caption.weight(.semibold))
                        .foregroundColor(AppSettings.darkText)
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color(hex: "#FEE2E2"))
                        .cornerRadius(10)
                        .padding(.horizontal)
                }
                contestsBlock
                pointsBlock
                prizeStoreBlock
                requestsBlock
            }
            .alert("Request this prize?", isPresented: $showConfirm, presenting: pendingItem) { item in
                Button("Request") {
                    Task {
                        let msg = await model.requestPrize(item, userId: currentUserId)
                        if let msg {
                            resultMessage = msg
                            showResult = true
                        }
                    }
                }
                Button("Not now", role: .cancel) {}
            } message: { item in
                Text("\(item.name) costs \(item.points) points. Points are taken off when the prize is handed out.")
            }
            .alert("Prize request", isPresented: $showResult) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(resultMessage ?? "")
            }
        }
    }

    private func sectionTitle(_ text: String) -> some View {
        Text(text)
            .font(.caption.weight(.semibold))
            // Titles sit on the page itself (dark in dark mode): the company color only on the light page; otherwise the system label color.
            .foregroundColor(theme.isThemed && colorScheme == .light ? theme.tint : .secondary)
            .padding(.horizontal)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: Contests

    @ViewBuilder
    private var contestsBlock: some View {
        if !shownContests.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                sectionTitle("CONTESTS")
                ForEach(shownContests) { c in
                    SisuContestCard(contest: c, board: model.boards[c.id])
                        .padding(.horizontal)
                }
            }
        } else if let msg = model.unavailableMessage {
            VStack(alignment: .leading, spacing: 10) {
                sectionTitle("CONTESTS")
                Text(msg)
                    .font(.subheadline)
                    .foregroundColor(AppSettings.darkText)
                    .padding()
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .themedCard()
                    .padding(.horizontal)
            }
        }
    }

    // MARK: Points

    @ViewBuilder
    private var pointsBlock: some View {
        if let pts = model.store?.points {
            VStack(alignment: .leading, spacing: 10) {
                sectionTitle("MY POINTS")
                VStack(alignment: .leading, spacing: 6) {
                    Text("\(pts.available)")
                        .font(.system(size: 38, weight: .bold, design: .rounded))
                        .foregroundColor(theme.isThemed ? theme.onButton : .white)
                    Text(pts.held > 0 ? "to spend  ·  \(pts.balance) total, \(pts.held) held on requests" : "points to spend")
                        .font(.caption.weight(.semibold))
                        .foregroundColor((theme.isThemed ? theme.onButton : Color.white).opacity(0.9))
                }
                .padding()
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(theme.panelGradient)
                .cornerRadius(16)
                .padding(.horizontal)
            }
        }
    }

    // MARK: Prize store

    @ViewBuilder
    private var prizeStoreBlock: some View {
        if let store = model.store, let items = store.items?.filter({ $0.active }), !items.isEmpty {
            let available = store.points?.available ?? 0
            VStack(alignment: .leading, spacing: 10) {
                sectionTitle("PRIZE STORE")
                VStack(spacing: 0) {
                    ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.name)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundColor(AppSettings.darkText)
                                Text("\(item.points) points")
                                    .font(.caption.weight(.semibold))
                                    .foregroundColor(theme.mutedText)
                            }
                            Spacer()
                            prizeButton(item: item, available: available)
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 10)
                        if index < items.count - 1 {
                            Divider().padding(.leading, 16)
                        }
                    }
                }
                .themedCard()
                .padding(.horizontal)
            }
        }
    }

    @ViewBuilder
    private func prizeButton(item: SisuStoreItem, available: Int) -> some View {
        let busy = model.requestingItemId != nil
        let enough = available >= item.points
        Button {
            pendingItem = item
            showConfirm = true
        } label: {
            Text(model.requestingItemId == item.id ? "Sending…" : (enough ? "Request" : "Need \(item.points - available) more"))
                .font(.subheadline.weight(.bold))
                .foregroundColor(enough && !busy ? theme.onButton : AppSettings.darkText)
                .padding(.horizontal, 14)
                .frame(minWidth: 92, minHeight: 44)
                .background(enough && !busy ? theme.buttonFill : Color.gray.opacity(0.22))
                .cornerRadius(10)
        }
        .buttonStyle(.plain)
        .disabled(!enough || busy || model.isOffline)
    }

    // MARK: My requests

    @ViewBuilder
    private var requestsBlock: some View {
        if let mine = model.store?.mine, !mine.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                sectionTitle("MY PRIZE REQUESTS")
                VStack(spacing: 0) {
                    ForEach(Array(mine.enumerated()), id: \.element.id) { index, r in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(r.item_name)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundColor(AppSettings.darkText)
                                Text("\(r.points) points")
                                    .font(.caption)
                                    .foregroundColor(theme.mutedText)
                            }
                            Spacer()
                            Text(r.statusLabel)
                                .font(.caption.weight(.bold))
                                .foregroundColor(statusColor(r.status))
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 10)
                        if index < mine.count - 1 {
                            Divider().padding(.leading, 16)
                        }
                    }
                }
                .themedCard()
                .padding(.horizontal)
            }
        }
    }

    private func statusColor(_ status: String) -> Color {
        switch status {
        case "approved", "handed_out": return Color(hex: "#047857")
        case "declined": return Color(hex: "#B91C1C")
        default: return AppSettings.darkText
        }
    }
}

// MARK: - Contest card

struct SisuContestCard: View {
    let contest: SisuContestListItem
    let board: SisuContestBoard?

    @ObservedObject private var theme = AppTheme.shared

    private var isLive: Bool { contest.phase == "live" }

    /// Top 5, plus me when I'm further down.
    private var shownRows: [SisuContestBoardRow] {
        guard let rows = board?.rows else { return [] }
        let top = Array(rows.prefix(5))
        if let me = rows.first(where: { $0.isMe }), !top.contains(where: { $0.userId == me.userId }) {
            return top + [me]
        }
        return top
    }

    private var prizeLine: String? {
        guard let first = board?.rewards.first(where: { $0.place == 1 }), !first.label.isEmpty else { return nil }
        return "1st place: \(first.label)"
    }

    private func countdown(to iso: String, prefix: String) -> String {
        guard let date = ISO8601DateParser.parse(iso) else { return "" }
        let secs = Int(date.timeIntervalSinceNow)
        if secs <= 0 { return isLive ? "Ending now" : "Starting now" }
        let days = secs / 86_400
        let hours = (secs % 86_400) / 3_600
        let mins = (secs % 3_600) / 60
        if days > 0 { return "\(prefix) \(days)d \(hours)h" }
        if hours > 0 { return "\(prefix) \(hours)h \(mins)m" }
        return "\(prefix) \(max(1, mins))m"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(contest.name)
                        .font(.subheadline.weight(.bold))
                        .foregroundColor(AppSettings.darkText)
                    Text("\(contest.formatLabel) · \(contest.metricLabel)")
                        .font(.caption)
                        .foregroundColor(theme.mutedText)
                }
                Spacer()
                // Re-evaluated every 30s so the countdown stays honest while the screen is open.
                TimelineView(.periodic(from: Date(), by: 30)) { _ in
                    Text(isLive ? countdown(to: contest.endsAt, prefix: "Ends in") : countdown(to: contest.startsAt, prefix: "Starts in"))
                        .font(.caption.weight(.bold))
                        .foregroundColor(isLive ? AppSettings.darkText : theme.tint)
                }
            }

            if !contest.entered {
                Text("You are not entered in this contest.")
                    .font(.caption)
                    .foregroundColor(theme.mutedText)
            }

            if let prizeLine {
                Label(prizeLine, systemImage: "gift.fill")
                    .font(.caption.weight(.semibold))
                    .foregroundColor(AppSettings.darkText)
            }

            if let me = board?.rows.first(where: { $0.isMe }) {
                HStack {
                    Text("You are #\(me.rank)")
                        .font(.subheadline.weight(.bold))
                        .foregroundColor(theme.tint)
                    Spacer()
                    Text("\(formatValue(me.value)) \(board?.valueLabel ?? "")")
                        .font(.caption.weight(.semibold))
                        .foregroundColor(AppSettings.darkText)
                }
            }

            if isLive {
                if shownRows.isEmpty {
                    Text("No standings yet.")
                        .font(.caption)
                        .foregroundColor(theme.mutedText)
                } else {
                    VStack(spacing: 0) {
                        ForEach(shownRows) { row in
                            HStack(spacing: 10) {
                                Text("\(row.rank)")
                                    .font(.subheadline.weight(.bold))
                                    .foregroundColor(AppSettings.darkText)
                                    .frame(width: 28, alignment: .leading)
                                Text(row.name)
                                    .font(.subheadline.weight(row.isMe ? .bold : .regular))
                                    .foregroundColor(AppSettings.darkText)
                                    .lineLimit(1)
                                Spacer()
                                Text(formatValue(row.value))
                                    .font(.subheadline.weight(.bold))
                                    .foregroundColor(AppSettings.darkText)
                            }
                            .padding(.vertical, 6)
                            .padding(.horizontal, 8)
                            .background(row.isMe ? theme.tint.opacity(0.12) : Color.clear)
                            .cornerRadius(8)
                        }
                    }
                }
            } else {
                Text("\(contest.entrants) people entered. Standings start when it begins.")
                    .font(.caption)
                    .foregroundColor(theme.mutedText)
            }
        }
        .padding()
        .frame(maxWidth: .infinity, alignment: .leading)
        .themedCard()
    }

    private func formatValue(_ v: Double) -> String {
        v.truncatingRemainder(dividingBy: 1) == 0 ? String(Int(v)) : String(format: "%.1f", v)
    }
}
