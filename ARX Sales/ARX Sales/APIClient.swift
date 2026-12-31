import Foundation
import Supabase

// MARK: - Dashboard Models

struct PersonalStats: Codable {
    let doorsKnocked: Int?
    let contacts: Int?
    let inspectionsSet: Int?
    let sits: Int?
    let sales: Int?
    let closeRate: Double?
    let efficiency: Double?
}

struct TeamMemberStats: Codable, Identifiable {
    let id: String
    let name: String?
    let role: String?
    let doorsKnocked: Int?
    let contacts: Int?
    let inspectionsSet: Int?
    let sits: Int?
    let sales: Int?
    let closeRate: String?
    let efficiency: String?
}

struct TeamStatsResponse: Codable {
    let setterStats: [TeamMemberStats]?
    let closerStats: [TeamMemberStats]?
}

// MARK: - Appointment Models (GET /api/appointments?filter=upcoming)

/// Slim decode of enriched appointment rows from `/api/appointments`.
/// Phone lives on nested `leads`; address prefers appointment.address_text then leads.
struct MobileAppointment: Decodable, Identifiable {
    let id: String
    let scheduled_for: String
    let appointment_type: String?
    let address_text: String?
    let status: String?
    let leads: MobileAppointmentLead?
    let closer: MobileAppointmentUser?
    let setter: MobileAppointmentUser?

    struct MobileAppointmentLead: Decodable {
        let homeowner_name: String?
        let phone: String?
        let address_text: String?
    }

    struct MobileAppointmentUser: Decodable {
        let id: String?
        let full_name: String?
        let role: String?
    }

    var homeownerName: String {
        let name = leads?.homeowner_name?.trimmingCharacters(in: .whitespacesAndNewlines)
        return (name?.isEmpty == false) ? name! : "Homeowner"
    }

    var displayAddress: String? {
        let apt = address_text?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let apt, !apt.isEmpty { return apt }
        let lead = leads?.address_text?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let lead, !lead.isEmpty { return lead }
        return nil
    }

    var phone: String? {
        let p = leads?.phone?.trimmingCharacters(in: .whitespacesAndNewlines)
        return (p?.isEmpty == false) ? p : nil
    }

    var scheduledDate: Date? {
        Self.parseISO8601(scheduled_for)
    }

    var typeLabel: String {
        switch appointment_type {
        case "inspection": return "Inspection"
        case "insurance_call": return "Insurance Call"
        case "follow_up": return "Follow-up"
        case nil, "": return "Appointment"
        default:
            return appointment_type!
                .replacingOccurrences(of: "_", with: " ")
                .capitalized
        }
    }

    static func parseISO8601(_ raw: String) -> Date? {
        let withFrac = ISO8601DateFormatter()
        withFrac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = withFrac.date(from: raw) { return d }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        return plain.date(from: raw)
    }
}

struct MobileAppointmentsResponse: Decodable {
    let appointments: [MobileAppointment]
}

/// Row from GET /api/mobile/leads — caller's attributed/owned canvass leads.
struct MobileLead: Decodable, Identifiable {
    let id: String
    let lat: Double?
    let lng: Double?
    let address_text: String?
    let homeowner_name: String?
    let phone: String?
    let canvass_disposition: String?
    let canvass_notes: String?
    let status: String?
    let created_at: String?
    let updated_at: String?

    var displayName: String {
        let name = homeowner_name?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let name, !name.isEmpty { return name }
        let addr = address_text?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let addr, !addr.isEmpty { return addr }
        return "Lead"
    }

    var hasCoordinate: Bool {
        guard let lat, let lng else { return false }
        return lat != 0 || lng != 0
    }

    var asCanvassPin: CanvassPin? {
        guard let lat, let lng, hasCoordinate else { return nil }
        return CanvassPin(
            id: id,
            lat: lat,
            lng: lng,
            d: canvass_disposition,
            s: status,
            o: nil,
            t: created_at,
            ia: nil,
            address_text: address_text,
            homeowner_name: homeowner_name,
            phone: phone,
            notes: canvass_notes
        )
    }

    /// Matches web canvass "Scheduled" filter: status=inspection and/or disposition inspection_scheduled.
    var isScheduled: Bool {
        status == "inspection" || canvass_disposition == "inspection_scheduled"
    }
}

struct MobileLeadsResponse: Decodable {
    let leads: [MobileLead]
    let hasMore: Bool?
}

// MARK: - Sisu Models

struct SisuLeaderboardEntry: Decodable, Identifiable {
    let user_id: String
    let full_name: String
    let role: String
    let primary_metric: Int
    let doors_knocked: Int
    let rank: Int
    let badge_count: Int
    var id: String { user_id }
}

struct SisuLeaderboardResponse: Decodable {
    let setters: [SisuLeaderboardEntry]
    let closers: [SisuLeaderboardEntry]
    let asOf: String
}

struct SisuBadge: Decodable, Identifiable {
    let id: String
    let badge_id: String
    let awarded_at: String
    let incentive_badges: SisuBadgeInfo?

    struct SisuBadgeInfo: Decodable {
        let name: String?
        let description: String?
        let icon_key: String?
        let color_hex: String?
        let image_url: String?
    }
}

struct SisuBadgesResponse: Decodable {
    let badges: [SisuBadge]
}

/// GET /api/commissions/weekly — week-to-date commission rows for the signed-in rep (estimate only).
struct WeeklyCommissionEstimate: Decodable {
    let weeklyTotal: Double
    let hasCompPlan: Bool
    let weekStart: String
    let weekEnd: String
    let role: String
    let perspectiveLane: String
    let isEstimate: Bool
}

/// A SPIFF ("Heat") program with the current rep's live progress toward it.
/// Mirrors `SpiffWithProgress` in lib/incentive-metrics.ts — do not add fields
/// that don't exist server-side; extend /api/sisu/incentives first.
struct SisuSpiff: Decodable, Identifiable {
    let id: String
    let name: String
    let description: String?
    let trigger_metric: String
    let threshold: Double
    let reward_type: String
    let reward_amount: Double?
    let reward_note: String?
    let eligible_roles: [String]
    let starts_at: String
    let ends_at: String
    let status: String
    let currentValue: Double
    let qualified: Bool
    let payout_amount: Double?
    let payroll_pay_date: String?

    /// 0...100, clamped. `threshold` can be 0 for misconfigured programs — guard divide-by-zero.
    var progressPct: Double {
        guard threshold > 0 else { return 0 }
        return min(100, max(0, (currentValue / threshold) * 100))
    }

    /// "$200 Cash", "$50 Gift Card", or "Recognition" — matches formatReward() on web.
    var rewardLabel: String {
        if reward_type == "recognition" { return "Recognition" }
        if let note = reward_note, !note.isEmpty { return note }
        if let amount = reward_amount {
            let formatted = String(format: "$%.0f", amount)
            return reward_type == "gift_card" ? "\(formatted) Gift Card" : "\(formatted) Cash"
        }
        return reward_type == "gift_card" ? "Gift Card" : "Cash"
    }

    /// Human label for the trigger metric — matches spiffMetricLabel() on web.
    var metricLabel: String {
        switch trigger_metric {
        case "inspections_set": return "Inspections Set"
        case "inspections_sat": return "Inspections Sat"
        case "closed_sales": return "Closed Sales"
        case "closed_revenue": return "Closed Revenue ($)"
        case "doors_knocked": return "Doors Knocked"
        case "close_rate": return "Close Rate (%)"
        case "upgrade_attached": return "Upgrades Attached"
        default: return trigger_metric.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }

    var endsAtDate: Date? { ISO8601DateParser.parse(ends_at) }

    /// "2d left", "6h left", "Ended" — matches timeRemainingLabel() on web.
    var timeRemainingLabel: String {
        guard let end = endsAtDate else { return "" }
        let diff = end.timeIntervalSinceNow
        if diff <= 0 { return "Ended" }
        let hours = diff / 3600
        if hours < 2 {
            let mins = Int(diff / 60)
            return "\(mins / 60)h \(String(format: "%02d", mins % 60))m left"
        }
        if hours < 24 { return "\(Int(hours))h left" }
        return "\(Int(hours / 24))d left"
    }

    /// Within 24h of ending and not yet qualified — surfaces urgency in the UI.
    var isUrgent: Bool {
        guard !qualified, let end = endsAtDate else { return false }
        let diff = end.timeIntervalSinceNow
        return diff > 0 && diff < 24 * 60 * 60
    }
}

/// A rep's active weekly targets. Mirrors `UserIncentiveGoal` in lib/incentive-metrics.ts.
/// Set by managers via the web admin; iOS is read-only.
struct SisuIncentiveGoal: Decodable {
    let id: String
    let weekly_doors_target: Int?
    let weekly_inspections_target: Int?
    let weekly_sales_target: Int?
    let weekly_revenue_target: Double?
    let effective_from: String
    let effective_to: String?

    var hasAnyTarget: Bool {
        weekly_doors_target != nil || weekly_inspections_target != nil
            || weekly_sales_target != nil || weekly_revenue_target != nil
    }
}

/// This-week live counts backing goal progress bars. Subset of `LiveMetrics` on
/// web (badge-milestone-only fields like doorsKnockedForBadge are omitted —
/// iOS doesn't need them since badge unlock progress isn't shown here).
struct SisuLiveMetrics: Decodable {
    let inspectionsSet: Int
    let doorsKnocked: Int
    let closedSales: Int
}

struct SisuIncentivesResponse: Decodable {
    let liveMetrics: SisuLiveMetrics
    let goal: SisuIncentiveGoal?
    let activeSpiffs: [SisuSpiff]
    let asOf: String
}

/// Minimal ISO8601 parser shared by Sisu models — handles both fractional-second
/// and whole-second timestamp formats Postgres/PostgREST can emit.
enum ISO8601DateParser {
    static func parse(_ string: String) -> Date? {
        let withFractional = ISO8601DateFormatter()
        withFractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = withFractional.date(from: string) { return date }
        let whole = ISO8601DateFormatter()
        whole.formatOptions = [.withInternetDateTime]
        return whole.date(from: string)
    }
}

// MARK: - Canvass Models

struct CanvassPin: Codable, Identifiable {
    let id: String
    let lat: Double
    let lng: Double
    let d: String?      // canvass_disposition
    let s: String?      // status
    let o: String?      // owner_user_id
    let t: String?      // created_at
    let ia: Bool?       // installation_agreement_signed (sold)
    /// Local-only pending sync marker (not from API).
    var isPending: Bool = false
    /// Queued edit to an existing server pin (distinct from new-lead pending).
    var isPendingEdit: Bool = false
    /// Local-only contact/address seed (My Leads, offline queue — not from viewport API).
    var address_text: String? = nil
    var homeowner_name: String? = nil
    var phone: String? = nil
    var notes: String? = nil

    enum CodingKeys: String, CodingKey {
        case id, lat, lng, d, s, o, t, ia
    }
    /// Whether map marker appearance should change (pending overlay, disposition, owner).
    func isMapDisplayEqual(to other: CanvassPin) -> Bool {
        d == other.d && s == other.s && o == other.o && ia == other.ia
            && isPending == other.isPending && isPendingEdit == other.isPendingEdit
            && lat == other.lat && lng == other.lng
    }
}

struct CanvassViewportResponse: Codable {
    let pins: [CanvassPin]
    let hasMore: Bool?
    let truncated: Bool?
}

struct CanvassLeadDetail: Decodable, Identifiable {
    let id: String
    let lat: Double?
    let lng: Double?
    let address_text: String?
    let homeowner_name: String?
    let phone: String?
    let email: String?
    let canvass_disposition: String?
    let canvass_notes: String?
    let status: String?
    let created_at: String?
    let updated_at: String?
    let owner_name: String?      // setter who last touched the lead
    // Latest appointment outcome (server adds these only when the viewer may see the lead; all optional).
    let inspection_outcome_label: String?
    let inspection_outcome_at: String?
    let inspection_outcome_by: String?
    let close_outcome_label: String?
    let close_outcome_at: String?
    let outcome_time_zone: String?   // company time zone the outcome dates are shown in

    private enum CodingKeys: String, CodingKey {
        case id, lat, lng, address_text, homeowner_name, phone, email
        case canvass_disposition, canvass_notes, status, created_at, updated_at
        case owner_name, owner
        case inspection_outcome_label, inspection_outcome_at, inspection_outcome_by
        case close_outcome_label, close_outcome_at, outcome_time_zone
    }

    private struct OwnerRef: Decodable {
        let full_name: String?
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        lat = Self.decodeFlexibleDouble(from: c, forKey: .lat)
        lng = Self.decodeFlexibleDouble(from: c, forKey: .lng)
        address_text = try c.decodeIfPresent(String.self, forKey: .address_text)
        homeowner_name = try c.decodeIfPresent(String.self, forKey: .homeowner_name)
        phone = try c.decodeIfPresent(String.self, forKey: .phone)
        email = try c.decodeIfPresent(String.self, forKey: .email)
        canvass_disposition = try c.decodeIfPresent(String.self, forKey: .canvass_disposition)
        canvass_notes = try c.decodeIfPresent(String.self, forKey: .canvass_notes)
        status = try c.decodeIfPresent(String.self, forKey: .status)
        created_at = try c.decodeIfPresent(String.self, forKey: .created_at)
        updated_at = try c.decodeIfPresent(String.self, forKey: .updated_at)
        inspection_outcome_label = try? c.decodeIfPresent(String.self, forKey: .inspection_outcome_label)
        inspection_outcome_at = try? c.decodeIfPresent(String.self, forKey: .inspection_outcome_at)
        inspection_outcome_by = try? c.decodeIfPresent(String.self, forKey: .inspection_outcome_by)
        close_outcome_label = try? c.decodeIfPresent(String.self, forKey: .close_outcome_label)
        close_outcome_at = try? c.decodeIfPresent(String.self, forKey: .close_outcome_at)
        outcome_time_zone = try? c.decodeIfPresent(String.self, forKey: .outcome_time_zone)

        var resolvedOwner = try c.decodeIfPresent(String.self, forKey: .owner_name)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if resolvedOwner?.isEmpty != false,
           let nested = try c.decodeIfPresent(OwnerRef.self, forKey: .owner),
           let nestedName = nested.full_name?.trimmingCharacters(in: .whitespacesAndNewlines),
           !nestedName.isEmpty {
            resolvedOwner = nestedName
        }
        owner_name = resolvedOwner
    }

    private static func decodeFlexibleDouble(
        from container: KeyedDecodingContainer<CodingKeys>,
        forKey key: CodingKeys
    ) -> Double? {
        if let value = try? container.decodeIfPresent(Double.self, forKey: key) {
            return value
        }
        guard let raw = try? container.decodeIfPresent(String.self, forKey: key) else {
            return nil
        }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        return Double(trimmed)
    }
}

/// Plain data payload — freely passed between the main actor and `OfflineLeadQueue`
/// (a background actor), so it opts out of the project's default MainActor isolation.
nonisolated struct SaveLeadRequest: Codable, Equatable {
    /// Who knocked, set at the tap. The server refuses the door (409) if someone else is signed in (lib/canvass-door-owner.ts).
    /// Missing on doors queued by older builds: those are in that person's own file and are sent as before.
    var knocked_by_user_id: String?
    var lead_id: String?
    var client_lead_id: String?
    var lat: Double?
    var lng: Double?
    var address_text: String?
    var homeowner_name: String?
    var phone: String?
    var canvass_disposition: String?
    var canvass_notes: String?
    var source: String = "canvass"
    /// Rep physical GPS at knock time (separate from property pin lat/lng).
    var rep_lat: Double?
    var rep_lng: Double?
    var rep_geo_accuracy: Double?
    var rep_geo_captured_at: String?

    /// Merge newer non-nil fields into this request (offline queue coalescing).
    mutating func merge(from newer: SaveLeadRequest) {
        if let v = newer.knocked_by_user_id { knocked_by_user_id = v }
        if let v = newer.lead_id { lead_id = v }
        if let v = newer.client_lead_id { client_lead_id = v }
        if let v = newer.lat { lat = v }
        if let v = newer.lng { lng = v }
        if let v = newer.address_text { address_text = v }
        if let v = newer.homeowner_name { homeowner_name = v }
        if let v = newer.phone { phone = v }
        if let v = newer.canvass_disposition { canvass_disposition = v }
        if let v = newer.canvass_notes { canvass_notes = v }
        if !newer.source.isEmpty { source = newer.source }
        if newer.rep_lat != nil {
            rep_lat = newer.rep_lat
            rep_lng = newer.rep_lng
            rep_geo_accuracy = newer.rep_geo_accuracy
            rep_geo_captured_at = newer.rep_geo_captured_at
        }
    }
}

struct SaveLeadResponse: Codable, Equatable {
    let lead_id: String?
    let status: String?
}

// MARK: - Opportunity Models

struct Opportunity: Decodable, Identifiable {
    let id: String
    let lead_id: String?
    let customer_id: String?
    let owner_user_id: String?
    let setter_user_id: String?
    let referral_partner_id: String?
    let address_text: String?
    let project_type: String?
    let status: String?
    let inspection_outcome: String?
    let inspection_outcome_at: String?
    let inspection_notes: String?
    let created_at: String?
    let updated_at: String?
    let leads: OppLead?
    let users: OppUser?
    let lead_phone: String?
    let lead_email: String?
    let inspection_date: String?

    struct OppLead: Decodable {
        let homeowner_name: String?
    }
    struct OppUser: Decodable {
        let full_name: String?
    }

    var displayName: String {
        leads?.homeowner_name ?? "Homeowner"
    }
    var closerName: String? { users?.full_name }

    var statusLabel: String {
        switch status {
        case "open": return "Open"
        case "in_progress": return "In Progress"
        case "negotiation": return "Negotiation"
        case "won": return "Won"
        case "lost": return "Lost"
        default: return status?.capitalized ?? "—"
        }
    }

    var statusColor: String {
        switch status {
        case "won": return "#10B981"
        case "lost": return "#EF4444"
        case "in_progress", "negotiation": return "#F59E0B"
        default: return "#3B82F6"
        }
    }

    var inspectionOutcomeLabel: String? {
        if let info = InspectionOutcomeInfo.find(inspection_outcome) { return info.label }
        switch inspection_outcome {
        case "completed": return "Inspected"
        case "no_show": return "No Show"
        case "cancelled": return "Cancelled"
        case "rescheduled": return "Rescheduled"
        default: return inspection_outcome?.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }

    /// Admin-configured outcome color; nil when the outcome isn't in the org's list.
    var inspectionOutcomeColorHex: String? {
        if let hex = InspectionOutcomeInfo.find(inspection_outcome)?.color { return hex }
        return inspection_outcome == "completed" ? "#22C55E" : nil   // legacy id, was green
    }
}

// MARK: - LiDAR measure payload (POST /api/opportunities/:id/measure/lidar)

struct LidarOpeningPayload: Encodable {
    /// window | door | garage_door | other (the server's names)
    let opening_type: String
    let quantity: Int
    let width_ft: Double
    let height_ft: Double
}

struct LidarElevationPayload: Encodable {
    let elevation_name: String
    /// Stable wall id so a re-upload updates the same wall.
    var client_face_id: String? = nil
    let wall_width_ft: Double?
    let wall_height_ft: Double?
    /// Only sent when the rep typed a gable; nil is omitted, so the server keeps whatever gable it already has.
    var gable_width_ft: Double? = nil
    var gable_height_ft: Double? = nil
    /// true = the rep removed the gable on the phone (the two gable values are then sent as 0 and mean "remove").
    var clear_gable: Bool? = nil
    /// Windows / doors / garage doors entered on the phone. nil (no openings) is omitted, so stored openings stay.
    var openings: [LidarOpeningPayload]? = nil
    /// "lidar" when the phone had LiDAR depth, "scan" for camera only.
    var source: String? = nil
    let lidar_confidence: Double?
    let captured_at: String?
}

struct LidarMeasurePayload: Encodable {
    let elevations: [LidarElevationPayload]
    let device_model: String?
    /// Set after the rep taps "Replace" on the finalized/hand-edited question.
    var confirmReplace: Bool? = nil
    /// Set after the rep taps "Keep old".
    var keepOld: Bool? = nil
    /// The wall names the rep was shown in the question; the server replaces only these.
    var confirmedWalls: [String]? = nil

    static func from(wallFaces: [WallFace], usedLiDAR: Bool = true) -> LidarMeasurePayload {
        let elevations = wallFaces.map { face -> LidarElevationPayload in
            let verts = face.vertices
            let ys = verts.map { Double($0.y) }.sorted()
            let p5 = percentile(ys, 0.05)
            let p95 = percentile(ys, 0.95)
            let heightM = max(0, p95 - p5)
            let heightFt = heightM * 3.28084
            let widthFt = heightFt > 0.5 ? face.areaSqFt / heightFt : nil
            let openings: [LidarOpeningPayload] = face.openings.map { o in
                let kind: String
                switch o.type {
                case .window: kind = "window"
                case .door:   kind = "door"
                case .garage: kind = "garage_door"
                case .other:  kind = "other"
                }
                return LidarOpeningPayload(opening_type: kind, quantity: 1, width_ft: o.widthFt, height_ft: o.heightFt)
            }
            return LidarElevationPayload(
                elevation_name: face.elevationName,
                client_face_id: face.clientFaceId.uuidString.lowercased(),
                wall_width_ft: widthFt.map { $0 > 0.5 ? $0 : nil } ?? nil,
                wall_height_ft: heightFt > 0.5 ? heightFt : nil,
                gable_width_ft: face.gableCleared ? 0 : ((face.gableBaseFt ?? 0) > 0 ? face.gableBaseFt : nil),
                gable_height_ft: face.gableCleared ? 0 : ((face.gableHeightFt ?? 0) > 0 ? face.gableHeightFt : nil),
                clear_gable: face.gableCleared ? true : nil,
                openings: openings.isEmpty ? nil : openings,
                source: usedLiDAR ? "lidar" : "scan",
                lidar_confidence: nil,
                captured_at: nil
            )
        }
        return LidarMeasurePayload(
            elevations: elevations.isEmpty
                ? [LidarElevationPayload(
                    elevation_name: "Front",
                    wall_width_ft: nil,
                    wall_height_ft: nil,
                    lidar_confidence: nil,
                    captured_at: nil
                )]
                : elevations,
            device_model: nil
        )
    }

    private static func percentile(_ sorted: [Double], _ p: Double) -> Double {
        guard !sorted.isEmpty else { return 0 }
        let vals = sorted
        let idx = Int(Double(vals.count - 1) * p)
        return vals[min(max(idx, 0), vals.count - 1)]
    }
}

// MARK: - Canvass Dispositions

struct CanvassDisposition: Identifiable, Codable {
    let id: String
    let label: String
    let color: String   // hex
    var active: Bool = true
    var sort_order: Int = 0

    /// Built-in fallback: first launch, offline, or an org that never customised its pin types.
    private static let defaults: [CanvassDisposition] = [
        .init(id: "hot_lead",        label: "Hot Lead",        color: "#EF4444"),
        .init(id: "go_back",         label: "Go Back",         color: "#F59E0B"),
        .init(id: "not_home",        label: "Not Home",        color: "#9CA3AF"),
        .init(id: "not_interested",  label: "Not Interested",  color: "#6B7280"),
        .init(id: "bad_roof",        label: "Bad Roof",        color: "#78716C"),
        .init(id: "renter",          label: "Renter",          color: "#A1A1AA"),
    ]

    private static let cacheKey = "canvass_dispositions_v1"

    /// Org's pin types (cached from the server), including retired ones.
    private static var stored: [CanvassDisposition] {
        guard let data = UserDefaults.standard.data(forKey: cacheKey),
              let list = try? JSONDecoder().decode([CanvassDisposition].self, from: data),
              !list.isEmpty else { return defaults }
        return list
    }

    /// Types offered in the picker — active only.
    static var all: [CanvassDisposition] { stored.filter { $0.active } }

    /// Lookup includes retired types so existing pins keep their label and color.
    /// Falls back to the built-in six like the web map does (its colors start from the defaults and
    /// the org's list is laid over them), so a pin whose id the org list lacks still gets its color.
    static func find(_ id: String?) -> CanvassDisposition? {
        stored.first { $0.id == id } ?? defaults.first { $0.id == id }
    }

    /// The org's "Solar Home" pin type — admin-created, so its id differs per org; matched by
    /// label exactly like the web map (findSolarHomeDispositionId in lib/canvass-pin-filter.ts).
    static var solarHomeId: String? {
        all.first { $0.label.range(of: #"\bsolar\b"#, options: [.regularExpression, .caseInsensitive]) != nil }?.id
    }

    fileprivate static func cache(_ list: [CanvassDisposition]?) {
        if let list, !list.isEmpty {
            UserDefaults.standard.set(try? JSONEncoder().encode(list), forKey: cacheKey)
        } else {
            UserDefaults.standard.removeObject(forKey: cacheKey)
        }
    }
}

// MARK: - Inspection Outcomes

struct InspectionOutcomeInfo: Codable {
    let id: String      // normalized: lowercase, hyphens → underscores
    let label: String
    let color: String   // hex
    let active: Bool

    private static let cacheKey = "inspection_outcomes_v1"

    private static var stored: [InspectionOutcomeInfo] {
        guard let data = UserDefaults.standard.data(forKey: cacheKey),
              let list = try? JSONDecoder().decode([InspectionOutcomeInfo].self, from: data)
        else { return [] }
        return list
    }

    /// Same id normalization the server applies, so `No-Show` and `no_show` match.
    static func find(_ raw: String?) -> InspectionOutcomeInfo? {
        let id = (raw ?? "").trimmingCharacters(in: .whitespaces).lowercased().replacingOccurrences(of: "-", with: "_")
        return stored.first { $0.id == id }
    }

    fileprivate static func cache(_ list: [InspectionOutcomeInfo]?) {
        guard let list, !list.isEmpty else { return }
        UserDefaults.standard.set(try? JSONEncoder().encode(list), forKey: cacheKey)
    }
}

// MARK: - Org Config (admin-configured lists)

enum OrgConfig {
    /// Pulls the org's pin types and inspection outcomes; on any failure the last cached
    /// lists (or built-in defaults) stay in use.
    static func refresh() async {
        struct Response: Decodable {
            let dispositions: [CanvassDisposition]?
            let inspection_outcomes: [InspectionOutcomeInfo]?
        }
        guard let data = try? await APIClient.request(path: "/api/mobile/org-config"),
              let resp = try? JSONDecoder().decode(Response.self, from: data) else { return }
        CanvassDisposition.cache(resp.dispositions)
        InspectionOutcomeInfo.cache(resp.inspection_outcomes)
    }
}

// MARK: - API Client

private final class AnsweredOnce { var done = false }

/// The work's answer, or nil when it takes longer than `seconds`. The work itself is not stopped.
@MainActor
func firstAnswer<T>(within seconds: Double, _ work: @escaping @MainActor () async -> T) async -> T? {
    let once = AnsweredOnce()
    return await withCheckedContinuation { (continuation: CheckedContinuation<T?, Never>) in
        Task { @MainActor in
            let answer = await work()
            if !once.done { once.done = true; continuation.resume(returning: answer) }
        }
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            if !once.done { once.done = true; continuation.resume(returning: nil) }
        }
    }
}

struct APIClient {
    /// The CRM's address, from the `CRM_BASE_URL` build setting (Info.plist key `CRMBaseURL`). No address is typed in
    /// code: change it per build configuration in the project's Build Settings. A missing or malformed value stops the
    /// app at launch instead of quietly talking to the wrong server.
    static let baseURL: String = {
        let raw = (Bundle.main.object(forInfoDictionaryKey: "CRMBaseURL") as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !raw.isEmpty, !raw.hasPrefix("$("),
              let url = URL(string: raw), let scheme = url.scheme, scheme == "https" || scheme == "http",
              url.host != nil else {
            fatalError("CRM_BASE_URL build setting is missing or not a URL (Info.plist CRMBaseURL = \(raw))")
        }
        return raw.hasSuffix("/") ? String(raw.dropLast()) : raw
    }()

    /// nil = not signed in, or an old token that could not be renewed within `seconds` (bad signal; the SDK alone would hold the
    /// caller for minutes). The renewal goes on by itself and the next request gets its result.
    static func bearerToken(within seconds: Double = 8) async -> String? {
        let session = await firstAnswer(within: seconds) { try? await supabase.auth.session }
        return session??.accessToken
    }

    /// The one place requests leave the app. A 401 is passed on as before, and SessionGate finds out whether it means "enter your code".
    static func send(_ req: URLRequest) async throws -> (Data, URLResponse) {
        let (data, response) = try await URLSession.shared.data(for: req)
        if (response as? HTTPURLResponse)?.statusCode == 401 { SessionGate.shared.sawUnauthorized() }
        return (data, response)
    }

    static func request(path: String, queryItems: [URLQueryItem] = []) async throws -> Data {
        guard let token = await bearerToken() else {
            throw APIError.unauthenticated
        }
        var components = URLComponents(string: baseURL + path)!
        if !queryItems.isEmpty { components.queryItems = queryItems }
        var req = URLRequest(url: components.url!)
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.timeoutInterval = 15
        let (data, response) = try await send(req)
        guard let http = response as? HTTPURLResponse, http.statusCode < 400 else {
            throw APIError.httpError((response as? HTTPURLResponse)?.statusCode ?? 0)
        }
        return data
    }

    /// `surfaceServerError`: on a 4xx/5xx with `{ "error": "..." }`, throw `APIError.serverMessage` with the server's words
    /// instead of `httpError(code)` (opt-in: existing callers match on `httpError`).
    static func post(path: String, body: some Encodable, timeout: TimeInterval = 15, surfaceServerError: Bool = false) async throws -> Data {
        guard let token = await bearerToken() else { throw APIError.unauthenticated }
        return try await post(path: path, body: body, accessToken: token, timeout: timeout, surfaceServerError: surfaceServerError)
    }

    static func post(path: String, body: some Encodable, accessToken: String, timeout: TimeInterval = 15, surfaceServerError: Bool = false) async throws -> Data {
        var req = URLRequest(url: URL(string: baseURL + path)!)
        req.httpMethod = "POST"
        req.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONEncoder().encode(body)
        req.timeoutInterval = timeout
        let (data, response) = try await send(req)
        guard let http = response as? HTTPURLResponse else {
            throw APIError.invalidResponse
        }
        guard http.statusCode < 400 else {
            if surfaceServerError,
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let msg = obj["error"] as? String, !msg.isEmpty {
                throw APIError.serverMessage(msg)
            }
            throw APIError.httpError(http.statusCode)
        }
        return data
    }

    /// DELETE /api/canvass/lead?id= — same call as the web "Delete Pin". A 404 counts as success
    /// (already gone), like web. Other failures surface the server's message, which says why
    /// (not your pin, signed customer, completed inspection...).
    static func deleteLead(id: String) async throws {
        guard let token = await bearerToken() else { throw APIError.unauthenticated }
        var components = URLComponents(string: baseURL + "/api/canvass/lead")!
        components.queryItems = [URLQueryItem(name: "id", value: id)]
        var req = URLRequest(url: components.url!)
        req.httpMethod = "DELETE"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.timeoutInterval = 20
        let (data, response) = try await send(req)
        guard let http = response as? HTTPURLResponse else { throw APIError.invalidResponse }
        if http.statusCode < 400 || http.statusCode == 404 { return }
        if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let msg = obj["error"] as? String, !msg.isEmpty {
            throw APIError.serverMessage(msg)
        }
        throw APIError.httpError(http.statusCode)
    }

    // MARK: - Soft wash sold at the door (GET/POST /api/canvass/soft-wash; the same server tool as the web canvass app)

    /// May this person sell a soft wash here, and the soft wash sub's open days. `enabled == false` = hide the button
    /// (or show `reason`, e.g. "Ask the office to sell this one").
    static func softWashSetup() async throws -> SoftWashSetup {
        let data = try await request(path: "/api/canvass/soft-wash")
        return try JSONDecoder().decode(SoftWashSetup.self, from: data)
    }

    /// The sale. Returns the `/q` signing link the homeowner signs on. The same `requestKey` always answers with the same
    /// link (a retry never makes a second sale). Server refusals come back as `APIError.serverMessage` with the server's words.
    static func sellSoftWash(_ body: SoftWashSaleRequest) async throws -> SoftWashSaleResponse {
        guard let token = await bearerToken() else { throw APIError.unauthenticated }
        var req = URLRequest(url: URL(string: baseURL + "/api/canvass/soft-wash")!)
        req.httpMethod = "POST"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONEncoder().encode(body)
        req.timeoutInterval = 25
        let (data, response) = try await send(req)
        guard let http = response as? HTTPURLResponse else { throw APIError.invalidResponse }
        if http.statusCode < 400 { return try JSONDecoder().decode(SoftWashSaleResponse.self, from: data) }
        if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let msg = obj["error"] as? String, !msg.isEmpty {
            throw APIError.serverMessage(msg)
        }
        throw APIError.httpError(http.statusCode)
    }

    // MARK: - "Sign here on my phone" for the door soft wash (GET/POST /api/canvass/soft-wash/in-person)

    /// What the customer is shown before signing (agreement summary, cancellation statement + notice, e-sign notice, code setting).
    /// `already == true` means the sale is already signed (treat as success).
    static func softWashInPersonView(token: String) async throws -> SoftWashInPersonView {
        guard let bearer = await bearerToken() else { throw APIError.unauthenticated }
        var components = URLComponents(string: baseURL + "/api/canvass/soft-wash/in-person")!
        components.queryItems = [URLQueryItem(name: "token", value: token)]
        var req = URLRequest(url: components.url!)
        req.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.timeoutInterval = 20
        let data = try await sendInPerson(req)
        return try JSONDecoder().decode(SoftWashInPersonView.self, from: data)
    }

    /// One step of the in-person flow: `check` (customer contact), `code` (send the 6-digit code), `sign`.
    /// Server refusals throw `SoftWashInPersonError` with the server's words (and its `code` / `changed` flags).
    static func softWashInPerson(_ body: SoftWashInPersonRequest) async throws -> SoftWashInPersonResponse {
        guard let bearer = await bearerToken() else { throw APIError.unauthenticated }
        var req = URLRequest(url: URL(string: baseURL + "/api/canvass/soft-wash/in-person")!)
        req.httpMethod = "POST"
        req.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONEncoder().encode(body)
        req.timeoutInterval = body.action == "sign" ? 60 : 25
        let data = try await sendInPerson(req)
        return try JSONDecoder().decode(SoftWashInPersonResponse.self, from: data)
    }

    private static func sendInPerson(_ req: URLRequest) async throws -> Data {
        let (data, response) = try await send(req)
        guard let http = response as? HTTPURLResponse else { throw APIError.invalidResponse }
        if http.statusCode < 400 { return data }
        let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        let msg = (obj?["error"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        if http.statusCode == 401 { throw APIError.unauthenticated }
        throw SoftWashInPersonError(
            message: msg ?? "Something went wrong (\(http.statusCode)). Try again.",
            code: obj?["code"] as? String,
            changed: (obj?["changed"] as? Bool) == true
        )
    }

    static func delete(path: String, body: some Encodable) async throws {
        guard let token = await bearerToken() else { throw APIError.unauthenticated }
        var req = URLRequest(url: URL(string: baseURL + path)!)
        req.httpMethod = "DELETE"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONEncoder().encode(body)
        req.timeoutInterval = 15
        let (_, response) = try await send(req)
        guard let http = response as? HTTPURLResponse, http.statusCode < 400 else {
            throw APIError.httpError((response as? HTTPURLResponse)?.statusCode ?? 0)
        }
    }

    // MARK: - Push token

    static func registerPushToken(_ deviceToken: String, environment: String) async throws {
        struct Body: Encodable {
            let device_token: String
            let platform: String
            let environment: String
        }
        _ = try await post(
            path: "/api/mobile/push-token",
            body: Body(device_token: deviceToken, platform: "ios", environment: environment)
        )
    }

    static func unregisterPushToken(_ deviceToken: String) async throws {
        struct Body: Encodable { let device_token: String }
        try await delete(path: "/api/mobile/push-token", body: Body(device_token: deviceToken))
    }

    // MARK: - Dashboard

    static func personalStats(timeframe: String = "week") async throws -> PersonalStats {
        let data = try await request(
            path: "/api/dashboard/personal-stats",
            queryItems: [URLQueryItem(name: "timeframe", value: timeframe)]
        )
        return try JSONDecoder().decode(PersonalStats.self, from: data)
    }

    static func teamStats(timeframe: String = "week") async throws -> TeamStatsResponse {
        let data = try await request(
            path: "/api/dashboard/team-stats",
            queryItems: [URLQueryItem(name: "timeframe", value: timeframe)]
        )
        return try JSONDecoder().decode(TeamStatsResponse.self, from: data)
    }

    // MARK: - Sisu

    static func sisuLeaderboard() async throws -> SisuLeaderboardResponse {
        struct EmptyBody: Encodable {}
        let data = try await post(path: "/api/sisu/leaderboard", body: EmptyBody())
        return try JSONDecoder().decode(SisuLeaderboardResponse.self, from: data)
    }

    static func sisuBadges(userId: String) async throws -> [SisuBadge] {
        let data = try await request(path: "/api/sisu/badges", queryItems: [
            URLQueryItem(name: "userId", value: userId)
        ])
        return try JSONDecoder().decode(SisuBadgesResponse.self, from: data).badges
    }

    static func sisuIncentives() async throws -> SisuIncentivesResponse {
        let data = try await request(path: "/api/sisu/incentives")
        return try JSONDecoder().decode(SisuIncentivesResponse.self, from: data)
    }

    static func weeklyCommissionEstimate() async throws -> WeeklyCommissionEstimate {
        let data = try await request(path: "/api/commissions/weekly")
        return try JSONDecoder().decode(WeeklyCommissionEstimate.self, from: data)
    }

    // MARK: - Appointments

    /// Upcoming scheduled appointments for the signed-in rep (Bearer-auth on existing web route).
    /// Decodes each row independently so one malformed appointment cannot hide the card.
    static func upcomingAppointments() async throws -> [MobileAppointment] {
        let data = try await request(path: "/api/appointments", queryItems: [
            URLQueryItem(name: "filter", value: "upcoming"),
        ])
        guard
            let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
            let rows = root["appointments"] as? [Any]
        else {
            return try JSONDecoder().decode(MobileAppointmentsResponse.self, from: data).appointments
        }
        let decoder = JSONDecoder()
        var out: [MobileAppointment] = []
        out.reserveCapacity(rows.count)
        for row in rows {
            guard JSONSerialization.isValidJSONObject(row),
                  let rowData = try? JSONSerialization.data(withJSONObject: row),
                  let apt = try? decoder.decode(MobileAppointment.self, from: rowData)
            else { continue }
            out.append(apt)
        }
        return out
    }

    // MARK: - My Leads

    static func myLeads() async throws -> MobileLeadsResponse {
        let data = try await request(path: "/api/mobile/leads")
        return try JSONDecoder().decode(MobileLeadsResponse.self, from: data)
    }

    // MARK: - Canvass

    static func viewportPins(minLat: Double, maxLat: Double, minLng: Double, maxLng: Double, zoom: Int, hiddenDisposition: String? = nil) async throws -> CanvassViewportResponse {
        var items = [
            URLQueryItem(name: "minLat", value: "\(minLat)"),
            URLQueryItem(name: "maxLat", value: "\(maxLat)"),
            URLQueryItem(name: "minLng", value: "\(minLng)"),
            URLQueryItem(name: "maxLng", value: "\(maxLng)"),
            URLQueryItem(name: "zoom",   value: "\(zoom)"),
        ]
        // Server-side too, not just on the phone: the viewport API caps pins per zoom level, and
        // hidden pins would otherwise use up that budget and leave real pins unloaded.
        if let hiddenDisposition {
            items.append(URLQueryItem(name: "disposition", value: "!\(hiddenDisposition)"))
        }
        let data = try await request(path: "/api/canvass/leads/viewport", queryItems: items)
        return try JSONDecoder().decode(CanvassViewportResponse.self, from: data)
    }

    static func leadDetails(ids: [String]) async throws -> [CanvassLeadDetail] {
        struct Body: Encodable { let ids: [String] }
        struct Response: Decodable { let leads: [CanvassLeadDetail] }
        let data = try await post(path: "/api/canvass/leads/viewport", body: Body(ids: ids))
        return (try JSONDecoder().decode(Response.self, from: data)).leads
    }

    /// Google reverse geocode via CRM (`GET /api/canvass/reverse-geocode`).
    static func reverseGeocodeCanvass(lat: Double, lng: Double) async -> String? {
        let cacheKey = String(format: "%.5f,%.5f", lat, lng)
        if let cached = reverseGeocodeCache[cacheKey] {
            return cached
        }
        struct Response: Decodable {
            let ok: Bool
            let address: String?
        }
        do {
            let data = try await request(path: "/api/canvass/reverse-geocode", queryItems: [
                URLQueryItem(name: "lat", value: "\(lat)"),
                URLQueryItem(name: "lng", value: "\(lng)"),
            ])
            let decoded = try JSONDecoder().decode(Response.self, from: data)
            guard decoded.ok, let addr = decoded.address?.trimmingCharacters(in: .whitespacesAndNewlines), !addr.isEmpty else {
                return nil
            }
            reverseGeocodeCache[cacheKey] = addr
            return addr
        } catch {
            return nil
        }
    }

    /// In-memory reverse-geocode results keyed by rounded lat/lng (session only).
    private static var reverseGeocodeCache: [String: String] = [:]

    static func saveLeadDirect(_ payload: SaveLeadRequest) async throws -> SaveLeadResponse {
        // Short wait: a rep is standing at the door, and without a token the door goes to the queue.
        guard let token = await bearerToken(within: 4) else { throw APIError.unauthenticated }
        return try await saveLeadDirect(payload, accessToken: token, owner: payload.knocked_by_user_id)
    }

    /// Never sends one person's door with another person's sign-in.
    static func saveLeadDirect(_ payload: SaveLeadRequest, accessToken: String, owner: String?) async throws -> SaveLeadResponse {
        if let owner, TwoStepRule.userId(accessToken: accessToken) != owner { throw APIError.unauthenticated }
        let data = try await post(path: "/api/canvass/lead", body: payload, accessToken: accessToken)
        return try JSONDecoder().decode(SaveLeadResponse.self, from: data)
    }

    /// Tries online save; on transport/5xx failure enqueues for offline replay.
    static func saveLeadQueued(_ payload: SaveLeadRequest) async throws -> SaveLeadOutcome {
        do {
            let response = try await saveLeadDirect(payload)
            return .synced(response)
        } catch {
            guard OfflineQueuePolicy.shouldQueue(error: error) else { throw error }
            let enqueued = await OfflineLeadQueue.shared.enqueue(payload)
            guard enqueued else { throw APIError.offlineQueueUnavailable }
            return .queuedOffline
        }
    }

    static func saveLead(_ payload: SaveLeadRequest) async throws -> SaveLeadResponse {
        let outcome = try await saveLeadQueued(payload)
        switch outcome {
        case .synced(let response):
            return response
        case .queuedOffline:
            throw APIError.offlineQueued
        }
    }

    // MARK: - Opportunities

    static func fetchOpportunities() async throws -> [Opportunity] {
        struct Response: Decodable { let opportunities: [Opportunity] }
        let data = try await request(path: "/api/opportunities", queryItems: [
            URLQueryItem(name: "full", value: "true"),
        ])
        return (try JSONDecoder().decode(Response.self, from: data)).opportunities
    }

    static func fetchOpportunity(id: String) async throws -> Opportunity {
        struct Response: Decodable { let opportunity: Opportunity }
        let data = try await request(path: "/api/opportunities/\(id)")
        return (try JSONDecoder().decode(Response.self, from: data)).opportunity
    }

    /// What the server said about a siding scan upload.
    enum LidarUploadResult {
        /// `nothingChanged` = Keep old and no other wall needed writing.
        case saved(nothingChanged: Bool)
        /// Nothing was written: these walls are in a finalized report or were edited by hand. Ask the rep.
        case needsConfirm(walls: [String])
    }

    enum LidarConflictChoice { case replace(walls: [String]), keepOld }

    /// POST siding wall-face data to the opportunity's LiDAR measure endpoint.
    /// First call without `choice`; if the result is `.needsConfirm`, ask the rep and call again with their answer.
    /// Throws the server's plain message when nothing could be saved.
    static func postLidarMeasure(opportunityId: String, wallFaces: [WallFace], usedLiDAR: Bool = true, choice: LidarConflictChoice? = nil) async throws -> LidarUploadResult {
        guard let token = await bearerToken() else { throw APIError.unauthenticated }
        var payload = LidarMeasurePayload.from(wallFaces: wallFaces, usedLiDAR: usedLiDAR)
        // Always send a key: a request with neither is treated by the server as an old app build (Keep old).
        payload.confirmReplace = false
        switch choice {
        case .replace(let walls)?: payload.confirmReplace = true; payload.confirmedWalls = walls
        case .keepOld?: payload.keepOld = true
        case nil: break
        }
        var req = URLRequest(url: URL(string: baseURL + "/api/opportunities/\(opportunityId)/measure/lidar")!)
        req.httpMethod = "POST"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONEncoder().encode(payload)
        req.timeoutInterval = 30
        let (data, response) = try await send(req)
        guard let http = response as? HTTPURLResponse else { throw APIError.invalidResponse }
        let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        if http.statusCode == 409, (obj?["code"] as? String) == "needs_confirm" {
            return .needsConfirm(walls: (obj?["affected"] as? [String]) ?? [])
        }
        if http.statusCode >= 400 {
            if let msg = obj?["error"] as? String, !msg.isEmpty { throw APIError.serverMessage(msg) }
            throw APIError.httpError(http.statusCode)
        }
        let wrote = ((obj?["created"] as? [Any])?.count ?? 0) + ((obj?["updated"] as? [Any])?.count ?? 0)
        return .saved(nothingChanged: wrote == 0)
    }

    // MARK: - Measurements

    static func measurementList() async throws -> [SavedMeasurement] {
        struct Response: Decodable { let measurements: [SavedMeasurement] }
        let data = try await request(path: "/api/measurements", queryItems: [
            URLQueryItem(name: "list", value: "true")
        ])
        return (try JSONDecoder().decode(Response.self, from: data)).measurements
    }

    static func saveMeasurement(_ payload: SaveMeasurementRequest) async throws -> String {
        struct Response: Decodable { let measurement: MeasurementResult? }
        struct MeasurementResult: Decodable { let id: String }
        let data = try await post(path: "/api/measurements", body: payload)
        let decoded = try JSONDecoder().decode(Response.self, from: data)
        guard let id = decoded.measurement?.id, !id.isEmpty else {
            throw APIError.invalidResponse
        }
        return id
    }
}

// MARK: - Measurement Payload

struct SaveMeasurementRequest: Encodable {
    let measurements: MeasurementPayload
    let opportunityId: String?

    struct MeasurementPayload: Encodable {
        let address: String
        let total_area_sqft: Double
        let total_squares: Double
        let scan_type: String       // "roof" or "siding"
        let used_lidar: Bool
        let facets: [FacetPayload]?
        let raw_data: RawData

        struct FacetPayload: Encodable {
            let area_sqft: Double
            let pitch: String           // e.g. "6/12"
            let pitch_degrees: Double
            let pitch_source: String    // always "manual" for iOS LiDAR
            let geometry_reviewed: Bool // always true — user reviewed in 3D
            let orientation: String     // "N" / "S" / "E" / "W"
            let points: [[Double]]?     // nil — iOS verts are world-space, not geo coords
        }

        struct RawData: Encodable {
            let roof_face_count: Int
            let wall_face_count: Int
            let total_siding_sqft: Double
        }
    }
}

extension SaveMeasurementRequest {
    init(scanResult: ScanResult, scanType: ScanType, address: String, opportunityId: String? = nil) {
        let isRoof = scanType == .roof

        let facets: [MeasurementPayload.FacetPayload]? = isRoof
            ? scanResult.roofFaces.map { face in
                MeasurementPayload.FacetPayload(
                    area_sqft: face.areaSqFt,
                    pitch: "\(face.pitchRise)/12",
                    pitch_degrees: face.pitchDegrees,
                    pitch_source: "manual",
                    geometry_reviewed: true,
                    orientation: compassDirection(face.azimuthDegrees),
                    points: nil
                )
            }
            : nil

        self.measurements = MeasurementPayload(
            address: address,
            total_area_sqft: isRoof ? scanResult.totalRoofSqFt : scanResult.totalSidingSqFt,
            total_squares: isRoof ? scanResult.totalRoofSquares : scanResult.totalSidingSquares,
            scan_type: scanType.rawValue,
            used_lidar: scanResult.usedLiDAR,
            facets: facets,
            raw_data: MeasurementPayload.RawData(
                roof_face_count: scanResult.roofFaces.count,
                wall_face_count: scanResult.wallFaces.count,
                total_siding_sqft: scanResult.totalSidingSqFt
            )
        )
        self.opportunityId = opportunityId
    }
}

// MARK: - Saved Measurement (API list response)

struct SavedMeasurement: Decodable, Identifiable {
    let id: String
    let address_text: String?
    let total_area_sqft: Double?
    let total_squares: Double?
    let facet_count: Int?
    let status: String?
    let created_at: String?
    let opportunity_id: String?
    let raw_data: RawDataField?

    struct RawDataField: Decodable {
        let scan_type: String?
        let used_lidar: Bool?
        let wall_face_count: Int?
        let total_siding_sqft: Double?
    }

    var scanTypeLabel: String { raw_data?.scan_type == "siding" ? "Siding" : "Roof" }
    var usedLiDAR: Bool { raw_data?.used_lidar ?? false }
}

private func compassDirection(_ degrees: Double) -> String {
    switch degrees {
    case 315...360, 0..<45:  return "N"
    case 45..<135:           return "E"
    case 135..<225:          return "S"
    default:                 return "W"
    }
}

struct SoftWashSetup: Decodable {
    struct Day: Decodable, Hashable {
        let date: String
        let label: String
    }
    let enabled: Bool
    let reason: String?
    let priceCents: Int?
    let priceLabel: String?
    let days: [Day]
    /// After signing, the rep may offer "Save a card for payment" (SaveCardStep). Older servers omit it: off.
    let saveCard: Bool?
}

struct SoftWashSaleRequest: Encodable {
    let leadId: String
    let name: String
    let phone: String?
    let email: String
    let date: String
    /// nil = the standard price; a very large house sends cents (at least the standard price).
    let priceCents: Int?
    let requestKey: String
}

struct SoftWashSaleResponse: Decodable {
    let url: String
    let proposalNumber: String?
    let date: String
    let dateLabel: String?
    let priceCents: Int
    let reused: Bool
}

/// A refusal from the in-person soft wash route: the server's own words, plus its machine `code` (e.g. `staff_contact`,
/// `code_wrong`) and `changed` (the quote was edited while the customer read it: reload and look it over again).
struct SoftWashInPersonError: Error, LocalizedError {
    let message: String
    let code: String?
    let changed: Bool
    var errorDescription: String? { message }
}

struct SoftWashInPersonRequest: Encodable {
    struct Consent: Encodable {
        let accepted: Bool
        let version: String
    }
    let action: String          // "check" | "code" | "sign"
    let token: String
    let customerEmail: String
    let customerPhone: String?
    var consent: Consent? = nil
    var code: String? = nil
    /// data:image/jpeg;base64,… (already shrunk on the phone)
    var photo: String? = nil
    var typedName: String? = nil
    var selectedIds: [String]? = nil
    var fingerprint: String? = nil
    var agreed: Bool? = nil
    /// data:image/png;base64,…
    var signature: String? = nil
}

struct SoftWashInPersonResponse: Decodable {
    let ok: Bool?
    let already: Bool?
    let sentTo: String?
    let codeRequired: Bool?
}

struct SoftWashInPersonView: Decodable {
    struct Company: Decodable { let name: String? }
    struct Line: Decodable, Identifiable {
        let id: String
        let name: String
        let description: String?
        let cents: Int?
    }
    struct Recurring: Decodable, Identifiable {
        let id: String
        let name: String
        let description: String?
        let detail: String?
    }
    struct Notice: Decodable {
        let title: String?
        let transactionDate: String?
        let paragraphs: [String]?
        let seller: [String]?
        let deadlineLine: String?
        let cancelLine: String?
    }
    struct TaxRow: Decodable {
        let label: String
        let cents: Int
    }
    struct AutoLine: Decodable {
        let name: String
        let cents: Int
    }
    struct Disclosure: Decodable {
        let version: String
        let heading: String?
        let paragraphs: [String]?
        let checkboxLabel: String?
    }
    let ok: Bool?
    let already: Bool?
    let company: Company?
    let customerName: String?
    let address: String?
    let title: String?
    let number: String?
    let scope: String?
    let lines: [Line]?
    let recurring: [Recurring]?
    let recurringTerms: [String]?
    let totalCents: Int?
    let subtotalCents: Int?
    let discountCents: Int?
    let taxRows: [TaxRow]?
    let autoLines: [AutoLine]?
    /// The server's words for what is due ("Deposit due after you approve: $X" / "Nothing due today" / empty).
    let dueText: String?
    /// False on a door soft wash (a one-off plan, no one-time total): the app hides the totals block, as the web does.
    let hasOneTime: Bool?
    /// The quote's full terms (the fingerprint covers them: the customer must be able to read them before signing).
    let terms: String?
    /// The sentence beside the agree tick, built on the server (one source with the web page).
    let agreeLabel: String?
    let fingerprint: String?
    let selectedIds: [String]?
    let cancelStatement: String?
    let notice: Notice?
    let disclosure: Disclosure?
    let codeRequired: Bool?
}

enum APIError: Error, LocalizedError {
    case unauthenticated
    case httpError(Int)
    case invalidResponse
    case offlineQueued
    case offlineQueueUnavailable
    /// Scheduling-specific errors returned by the server (e.g. conflict, no closer).
    case schedulingConflict(String)
    /// The server's own `{ "error": ... }` text, shown as-is (e.g. delete permission failures).
    case serverMessage(String)
    var errorDescription: String? {
        switch self {
        case .unauthenticated: return "Not signed in"
        case .httpError(let code): return "Server error (\(code))"
        case .invalidResponse: return "Unexpected server response"
        case .offlineQueued: return "Saved offline — will sync when back online"
        case .offlineQueueUnavailable: return "Not signed in — could not save offline"
        case .schedulingConflict(let msg): return msg
        case .serverMessage(let msg): return msg
        }
    }
}

// MARK: - Mobile app (ARX Sales)

/// Flags from `GET /api/mobile/capabilities` — match Admin → Roles “View Opportunities”.
struct MobileAppCapabilities: Decodable, Equatable {
    /// False for inside-sales queue workers — ARX Sales is the field-canvassing app for
    /// setters/closers. Defaults `true` so an older cached value / offline-first launch
    /// never strands a legitimate field rep; the server is authoritative once reachable.
    let appAccess: Bool
    let opportunitiesTab: Bool
    let measureTab: Bool
    let weatherOverlay: Bool
    /// Company's Roof-age layer add-on is on (older servers omit it: treated as off).
    let roofAgeLayer: Bool
    let solarLayer: Bool
    /// Referred By decides who is paid on a deal; only payroll-attribution roles may set it.
    let referredByEdit: Bool
    /// Company look colors (Settings → Company look). Nil / null colors = Plain. Older servers omit it.
    let look: CompanyLookPayload?

    enum CodingKeys: String, CodingKey {
        case appAccess = "app_access"
        case opportunitiesTab = "opportunities_tab"
        case measureTab = "measure_tab"
        case weatherOverlay = "weather_overlay"
        case roofAgeLayer = "roof_age_layer"
        case solarLayer = "solar_layer"
        case referredByEdit = "referred_by_edit"
        case look
    }

    init(appAccess: Bool = true, opportunitiesTab: Bool = false, measureTab: Bool = false, weatherOverlay: Bool = false, roofAgeLayer: Bool = false, solarLayer: Bool = false, referredByEdit: Bool = false, look: CompanyLookPayload? = nil) {
        self.appAccess = appAccess
        self.opportunitiesTab = opportunitiesTab
        self.measureTab = measureTab
        self.weatherOverlay = weatherOverlay
        self.roofAgeLayer = roofAgeLayer
        self.solarLayer = solarLayer
        self.referredByEdit = referredByEdit
        self.look = look
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        appAccess = try c.decodeIfPresent(Bool.self, forKey: .appAccess) ?? true
        opportunitiesTab = try c.decodeIfPresent(Bool.self, forKey: .opportunitiesTab) ?? false
        measureTab = try c.decodeIfPresent(Bool.self, forKey: .measureTab) ?? false
        weatherOverlay = try c.decodeIfPresent(Bool.self, forKey: .weatherOverlay) ?? false
        roofAgeLayer = try c.decodeIfPresent(Bool.self, forKey: .roofAgeLayer) ?? false
        solarLayer = try c.decodeIfPresent(Bool.self, forKey: .solarLayer) ?? false
        referredByEdit = try c.decodeIfPresent(Bool.self, forKey: .referredByEdit) ?? false
        look = try? c.decodeIfPresent(CompanyLookPayload.self, forKey: .look)
    }
}

extension APIClient {
    static func mobileCapabilities() async throws -> MobileAppCapabilities {
        let data = try await request(path: "/api/mobile/capabilities", queryItems: [])
        return try JSONDecoder().decode(MobileAppCapabilities.self, from: data)
    }
}

// MARK: - Canvass scheduling (round-robin teams + availability)

struct CanvassSchedulingTeam: Decodable, Identifiable, Hashable {
    let id: String
    let name: String
}

struct CanvassSchedulingMeta: Decodable {
    let teams: [CanvassSchedulingTeam]
    let inspection_duration: Int
    let user_team_id: String?
}

struct CanvassAvailabilitySlot: Decodable, Identifiable, Hashable {
    var id: String { time }
    let time: String
    let display: String
    let available: Bool
    let availableClosers: Int?

    enum CodingKeys: String, CodingKey {
        case time, display, available
        case availableClosers = "availableClosers"
    }
}

struct CanvassTeamAvailabilityResponse: Decodable {
    let slots: [CanvassAvailabilitySlot]
    let timezone: String?
    let hasCalendar: Bool?
    let closersInQueue: Int?
}

extension APIClient {
    static func fetchCanvassSchedulingMeta() async throws -> CanvassSchedulingMeta {
        let data = try await request(path: "/api/canvass/scheduling-meta")
        return try JSONDecoder().decode(CanvassSchedulingMeta.self, from: data)
    }

    static func fetchTeamAvailability(teamId: String, dateYmd: String, durationMinutes: Int) async throws -> CanvassTeamAvailabilityResponse {
        let data = try await request(path: "/api/canvass/team-availability", queryItems: [
            URLQueryItem(name: "team_id", value: teamId),
            URLQueryItem(name: "date", value: dateYmd),
            URLQueryItem(name: "duration", value: "\(durationMinutes)"),
            // Applies the Inspection buffer from Admin → Scheduling; matches the web canvass picker.
            URLQueryItem(name: "slot_kind", value: "inspection"),
        ])
        return try JSONDecoder().decode(CanvassTeamAvailabilityResponse.self, from: data)
    }
}

// MARK: - Schedule Inspection

/// POST body for `/api/canvass/lead` when scheduling (existing lead or create+schedule in one request).
struct CanvassLeadScheduleRequest: Encodable {
    var lead_id: String?
    var client_lead_id: String?
    var lat: Double?
    var lng: Double?
    var address_text: String?
    var homeowner_name: String?
    var phone: String?
    var canvass_disposition: String?
    var canvass_notes: String?
    /// Omitted when scheduling an existing lead so CRM source (e.g. Instant Estimate) is preserved.
    var source: String?
    var rep_lat: Double?
    var rep_lng: Double?
    var rep_geo_accuracy: Double?
    var rep_geo_captured_at: String?
    let schedule_inspection: Bool = true
    var inspection_scheduled_for: String
    let use_round_robin: Bool = true
    /// Web canvass sends `team:{uuid}` here for round-robin team scheduling.
    var closer_user_id: String?

    /// Blank strings encode as `""` and the canvass API treats present keys as patches (empty → null).
    /// Existing-lead schedule must omit unset contact/disposition fields so CRM data is not wiped.
    private static func schedulePatchFieldIfNonEmpty(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        return trimmed
    }

    /// Existing synced pin — omit coordinates so the server does not erase the house pin.
    static func forExistingLead(
        id: String,
        from save: SaveLeadRequest,
        inspectionScheduledFor localTime: String,
        scheduleNotes: String?,
        roundRobinTeamId: String? = nil
    ) -> CanvassLeadScheduleRequest {
        let mergedNotes: String? = {
            guard let scheduleNotes else { return save.canvass_notes }
            if let existing = save.canvass_notes, !existing.isEmpty {
                return existing + "\n\n" + scheduleNotes
            }
            return scheduleNotes
        }()
        return CanvassLeadScheduleRequest(
            lead_id: id,
            address_text: schedulePatchFieldIfNonEmpty(save.address_text),
            homeowner_name: schedulePatchFieldIfNonEmpty(save.homeowner_name),
            phone: schedulePatchFieldIfNonEmpty(save.phone),
            canvass_disposition: schedulePatchFieldIfNonEmpty(save.canvass_disposition),
            canvass_notes: schedulePatchFieldIfNonEmpty(mergedNotes),
            source: nil,
            rep_lat: save.rep_lat,
            rep_lng: save.rep_lng,
            rep_geo_accuracy: save.rep_geo_accuracy,
            rep_geo_captured_at: save.rep_geo_captured_at,
            inspection_scheduled_for: localTime,
            closer_user_id: roundRobinTeamId.map { "team:\($0)" }
        )
    }

    /// New knock or offline-pending pin — lead row is created (or deduped) in the same request.
    static func forCreateAndSchedule(
        from save: SaveLeadRequest,
        inspectionScheduledFor localTime: String,
        canvassNotes: String?,
        roundRobinTeamId: String? = nil
    ) -> CanvassLeadScheduleRequest {
        CanvassLeadScheduleRequest(
            lead_id: save.lead_id,
            client_lead_id: save.client_lead_id,
            lat: save.lat,
            lng: save.lng,
            address_text: save.address_text,
            homeowner_name: save.homeowner_name,
            phone: save.phone,
            canvass_disposition: save.canvass_disposition,
            canvass_notes: canvassNotes ?? save.canvass_notes,
            source: save.source,
            rep_lat: save.rep_lat,
            rep_lng: save.rep_lng,
            rep_geo_accuracy: save.rep_geo_accuracy,
            rep_geo_captured_at: save.rep_geo_captured_at,
            inspection_scheduled_for: localTime,
            closer_user_id: roundRobinTeamId.map { "team:\($0)" }
        )
    }
}

struct ScheduleInspectionResponse: Decodable {
    let lead_id: String?
    let opportunity_id: String?
    let appointment_id: String?
    let assigned_closer: String?
    let calendar_synced: Bool?
    let calendar_error: String?
    /// Server-side error code, present on 4xx responses.
    let code: String?
    let error: String?
}

extension APIClient {
    /// POST `/api/canvass/lead` with `schedule_inspection = true` (never queued offline).
    /// Throws `APIError.schedulingConflict` with a human-readable message on 4xx scheduling errors.
    static func scheduleInspection(_ payload: CanvassLeadScheduleRequest) async throws -> ScheduleInspectionResponse {
        guard let token = await bearerToken() else { throw APIError.unauthenticated }
        var req = URLRequest(url: URL(string: baseURL + "/api/canvass/lead")!)
        req.httpMethod = "POST"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONEncoder().encode(payload)
        req.timeoutInterval = 30 // scheduling involves calendar + email — allow more time

        let (data, response) = try await send(req)
        let http = response as? HTTPURLResponse
        let statusCode = http?.statusCode ?? 0

        // On 4xx, attempt to surface the server's error message to the user.
        if statusCode >= 400 {
            if let body = try? JSONDecoder().decode(ScheduleInspectionResponse.self, from: data),
               let msg = body.error, !msg.isEmpty {
                throw APIError.schedulingConflict(msg)
            }
            throw APIError.httpError(statusCode)
        }

        return try JSONDecoder().decode(ScheduleInspectionResponse.self, from: data)
    }
}
