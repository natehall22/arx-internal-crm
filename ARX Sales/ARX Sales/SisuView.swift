import SwiftUI
import Supabase

// MARK: - Sisu (rep gamification hub — weekly rank, badges, leaderboard)

struct SisuView: View {
    var onOpenSettings: (() -> Void)? = nil

    @State private var leaderboard: SisuLeaderboardResponse?
    @State private var badges: [SisuBadge] = []
    @State private var incentives: SisuIncentivesResponse?
    @State private var weeklyPayEstimate: WeeklyCommissionEstimate?
    @State private var currentUserId: String?
    @State private var isLoading = true
    @State private var error: String?
    @State private var selectedBoard: Board = .closers
    @State private var appointmentRefreshToken = 0
    @StateObject private var contestsModel = SisuContestsModel()
    @ObservedObject private var theme = AppTheme.shared
    @ObservedObject private var pushManager = PushManager.shared
    @Environment(\.scenePhase) private var scenePhase

    private enum Board: String, CaseIterable {
        case setters = "Setters"
        case closers = "Closers"
    }

    var body: some View {
        NavigationView {
            ScrollView {
                VStack(spacing: 20) {
                    Image("SisuLogo")
                        .resizable()
                        .scaledToFit()
                        .frame(height: 30)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal)
                        .accessibilityLabel("Sisu")
                        .accessibilityAddTraits(.isHeader)

                    // Additive — hides itself when empty / fetch fails; never blanks hub.
                    NextAppointmentCard(refreshToken: appointmentRefreshToken)

                    if isLoading {
                        ProgressView("Loading…")
                            .frame(maxWidth: .infinity)
                            .padding(.top, 60)
                    } else if let error {
                        VStack(spacing: 12) {
                            Image(systemName: "wifi.exclamationmark")
                                .font(.system(size: 40))
                                .foregroundColor(AppTheme.mutedText)
                            Text(error).foregroundColor(AppTheme.mutedText)
                            Button { Task { await loadData() } } label: {
                                Text("Retry")
                                    .padding(.horizontal, 20)
                                    .frame(minHeight: 44)
                            }
                            .buttonStyle(AccentPrimaryButtonStyle())
                        }
                        .padding(.top, 60)
                        SisuContestsSection(model: contestsModel, currentUserId: currentUserId)
                    } else {
                        myRankCard
                        payEstimateSection
                        spiffsSection
                        SisuContestsSection(model: contestsModel, currentUserId: currentUserId)
                        goalSection
                        badgesSection
                        leaderboardSection
                    }
                }
                .padding(.bottom, AppSettings.floatingTabContentInset)
            }
            .navigationTitle("Sisu")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Color.clear.accessibilityHidden(true)
                }
                ToolbarItem(placement: .navigationBarTrailing) {
                    Button { onOpenSettings?() } label: {
                        Image(systemName: "gearshape.fill")
                    }
                    .accessibilityLabel("Settings")
                }
            }
            .refreshable {
                appointmentRefreshToken += 1
                await loadData()
            }
        }
        .task { await loadData() }
        // A Sisu push tap (contest started / ended, prize approved) or coming back to the app reloads contests and points.
        .onChange(of: pushManager.sisuRefreshToken) { _ in
            Task { await loadData() }
        }
        .onChange(of: scenePhase) { phase in
            if phase == .active, !isLoading {
                Task { await contestsModel.load(userId: currentUserId) }
            }
        }
    }

    // MARK: - My Rank

    private var myEntry: SisuLeaderboardEntry? {
        guard let currentUserId else { return nil }
        return (leaderboard?.setters ?? []).first(where: { $0.user_id == currentUserId })
            ?? (leaderboard?.closers ?? []).first(where: { $0.user_id == currentUserId })
    }

    private var myEntryBoard: Board? {
        guard let currentUserId else { return nil }
        if (leaderboard?.closers ?? []).contains(where: { $0.user_id == currentUserId }) { return .closers }
        if (leaderboard?.setters ?? []).contains(where: { $0.user_id == currentUserId }) { return .setters }
        return nil
    }

    @ViewBuilder
    private var myRankCard: some View {
        if let me = myEntry {
            VStack(spacing: 14) {
                HStack {
                    Text("THIS WEEK")
                        .font(.caption.weight(.semibold))
                        .foregroundColor(AppTheme.mutedText)
                    Spacer()
                    if let board = myEntryBoard {
                        Text(board == .closers ? "Closer" : "Setter")
                            .font(.caption.weight(.semibold))
                            .foregroundColor(theme.tint)
                    }
                }

                HStack(spacing: 20) {
                    VStack(spacing: 2) {
                        Text(rankEmoji(me.rank))
                            .font(.system(size: 30))
                        Text("Rank \(me.rank)")
                            .font(.caption2).foregroundColor(AppTheme.mutedText)
                    }
                    Divider().frame(height: 44)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("\(me.primary_metric)")
                            .font(.system(size: 30, weight: .bold, design: .rounded))
                        Text(myEntryBoard == .closers ? "Sales" : "Inspections")
                            .font(.caption2).foregroundColor(AppTheme.mutedText)
                    }
                    Spacer()
                    VStack(alignment: .trailing, spacing: 2) {
                        HStack(spacing: 4) {
                            Image(systemName: "medal.fill").foregroundColor(AppTheme.warningText)
                            Text("\(me.badge_count)")
                                .font(.system(size: 20, weight: .bold, design: .rounded))
                        }
                        Text("Badges")
                            .font(.caption2).foregroundColor(AppTheme.mutedText)
                    }
                }
            }
            .padding()
            .themedCard()
            .padding(.horizontal)
        }
    }

    private func rankEmoji(_ rank: Int) -> String {
        switch rank {
        case 1: return "🥇"
        case 2: return "🥈"
        case 3: return "🥉"
        default: return "#\(rank)"
        }
    }

    // MARK: - Weekly commission estimate (funded rows — not payroll)

    @ViewBuilder
    private var payEstimateSection: some View {
        if let est = weeklyPayEstimate {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text("THIS WEEK'S COMMISSION ESTIMATE")
                        .font(.caption.weight(.semibold))
                        .foregroundColor(AppTheme.mutedText)
                    Spacer()
                    Text(payEstimateLaneChip(est.perspectiveLane))
                        .font(.caption2.weight(.semibold))
                        .foregroundColor(theme.tint)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(theme.tint.opacity(0.12))
                        .cornerRadius(8)
                }

                Text(formatPayEstimateAmount(est.weeklyTotal))
                    .font(.system(size: 34, weight: .bold, design: .rounded))
                    .foregroundColor(AppSettings.darkText)

                Text("Not a paycheck — estimate from funded commission rows.")
                    .font(.caption2)
                    .foregroundColor(AppTheme.mutedText)

                Text(payEstimateSubtitle(for: est))
                    .font(.caption)
                    .foregroundColor(AppTheme.mutedText)

                if let laneHint = payEstimateLaneHint(est.perspectiveLane) {
                    Text(laneHint)
                        .font(.caption2)
                        .foregroundColor(AppTheme.mutedText)
                }

                if !est.hasCompPlan {
                    Text("Ask your manager to assign a comp plan so commission can accrue on your deals.")
                        .font(.caption2)
                        .foregroundColor(AppTheme.warningText)
                }
            }
            .padding()
            .themedCard()
            .padding(.horizontal)
        }
    }

    private func formatPayEstimateAmount(_ amount: Double) -> String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.maximumFractionDigits = amount.truncatingRemainder(dividingBy: 1) == 0 ? 0 : 2
        return formatter.string(from: NSNumber(value: amount)) ?? String(format: "$%.2f", amount)
    }

    private func payEstimateLaneChip(_ lane: String) -> String {
        switch lane {
        case "setter": return "Setter"
        case "closer": return "Closer"
        case "manager": return "Manager"
        default: return "Rep"
        }
    }

    private func payEstimateSubtitle(for _: WeeklyCommissionEstimate) -> String {
        "Estimate of your commission earnings this week (Sun–Sat ET)."
    }

    private func payEstimateLaneHint(_ lane: String) -> String? {
        switch lane {
        case "setter": return "Shown for your Setter role."
        case "closer": return "Shown for your Closer role."
        case "manager": return "Shown for your Manager role."
        default: return nil
        }
    }

    // MARK: - Active SPIFFs (live money — sits right under the rank card on purpose)

    @ViewBuilder
    private var spiffsSection: some View {
        if let spiffs = incentives?.activeSpiffs, !spiffs.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                Text("ACTIVE SPIFFS")
                    .font(.caption.weight(.semibold))
                    .foregroundColor(AppTheme.mutedText)
                    .padding(.horizontal)

                ForEach(spiffs) { spiff in
                    SpiffCard(spiff: spiff)
                        .padding(.horizontal)
                }
            }
        }
    }

    // MARK: - Weekly Goal (personal targets — calmer than SPIFFs by design)

    @ViewBuilder
    private var goalSection: some View {
        if let inc = incentives, let goal = inc.goal, goal.hasAnyTarget {
            VStack(alignment: .leading, spacing: 10) {
                Text("MY WEEKLY GOAL")
                    .font(.caption.weight(.semibold))
                    .foregroundColor(AppTheme.mutedText)
                    .padding(.horizontal)

                VStack(spacing: 12) {
                    if let target = goal.weekly_doors_target {
                        GoalProgressRow(label: "Doors", current: inc.liveMetrics.doorsKnocked, target: target)
                    }
                    if let target = goal.weekly_inspections_target {
                        GoalProgressRow(label: "Inspections", current: inc.liveMetrics.inspectionsSet, target: target)
                    }
                    if let target = goal.weekly_sales_target {
                        GoalProgressRow(label: "Sales", current: inc.liveMetrics.closedSales, target: target)
                    }
                }
                .padding()
                .themedCard()
                .padding(.horizontal)
            }
        }
    }

    // MARK: - Badges

    @ViewBuilder
    private var badgesSection: some View {
        if !badges.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                Text("BADGES")
                    .font(.caption.weight(.semibold))
                    .foregroundColor(AppTheme.mutedText)
                    .padding(.horizontal)

                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 12) {
                        ForEach(badges) { badge in
                            BadgeChip(badge: badge)
                        }
                    }
                    .padding(.horizontal)
                }
            }
        }
    }

    // MARK: - Leaderboard

    private var leaderboardSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            Picker("Board", selection: $selectedBoard) {
                ForEach(Board.allCases, id: \.self) { board in
                    Text(board.rawValue).tag(board)
                }
            }
            .pickerStyle(.segmented)
            .padding(.horizontal)

            let entries = selectedBoard == .closers ? (leaderboard?.closers ?? []) : (leaderboard?.setters ?? [])
            if entries.isEmpty {
                Text("No activity yet this week")
                    .font(.subheadline).foregroundColor(AppTheme.mutedText)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 24)
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(entries.prefix(15).enumerated()), id: \.element.id) { index, entry in
                        SisuLeaderboardRow(
                            entry: entry,
                            metricLabel: selectedBoard == .closers ? "Sales" : "Inspections",
                            isMe: entry.user_id == currentUserId
                        )
                        if index < min(entries.count, 15) - 1 {
                            Divider().padding(.leading, 56)
                        }
                    }
                }
                .themedCard(radius: 14)
                .padding(.horizontal)
            }
        }
    }

    // MARK: - Load

    private func loadData() async {
        isLoading = true
        error = nil
        do {
            currentUserId = try? await supabase.auth.session.user.id.uuidString.lowercased()
            // Contests, points and the prize store load on their own (cached for offline; hide on a 403): a failed
            // leaderboard must not hide them, and they never throw.
            await contestsModel.load(userId: currentUserId)
            async let lb = APIClient.sisuLeaderboard()
            let board = try await lb
            leaderboard = board

            if let uid = currentUserId {
                badges = (try? await APIClient.sisuBadges(userId: uid)) ?? []
            }

            // SPIFFs/goal are additive — a failure here shouldn't blank the whole hub.
            incentives = try? await APIClient.sisuIncentives()

            // Pay estimate is additive — failure hides only this card.
            weeklyPayEstimate = try? await APIClient.weeklyCommissionEstimate()

            // Board defaults to wherever the rep actually shows up.
            if let myBoard = myEntryBoard {
                selectedBoard = myBoard
            }
        } catch {
            self.error = error.localizedDescription
        }
        isLoading = false
    }
}

// MARK: - SPIFF Card

struct SpiffCard: View {
    let spiff: SisuSpiff
    @ObservedObject private var theme = AppTheme.shared

    private var accent: Color {
        if spiff.qualified { return AppTheme.successText }
        if spiff.isUrgent { return AppTheme.errorText }
        return theme.tint
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(spiff.name)
                        .font(.subheadline.weight(.bold))
                        .foregroundColor(AppSettings.darkText)
                    Text(spiff.metricLabel)
                        .font(.caption)
                        .foregroundColor(AppTheme.mutedText)
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 2) {
                    Text(spiff.rewardLabel)
                        .font(.subheadline.weight(.bold))
                        .foregroundColor(accent)
                    Text(spiff.timeRemainingLabel)
                        .font(.caption2.weight(spiff.isUrgent ? .bold : .regular))
                        .foregroundColor(spiff.isUrgent ? AppTheme.errorText : AppTheme.mutedText)
                }
            }

            // Progress toward the threshold
            VStack(alignment: .leading, spacing: 4) {
                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        Capsule().fill(accent.opacity(0.15))
                        Capsule()
                            .fill(accent)
                            .frame(width: max(8, geo.size.width * spiff.progressPct / 100))
                    }
                }
                .frame(height: 8)

                HStack {
                    if spiff.qualified {
                        Label("Qualified!", systemImage: "checkmark.seal.fill")
                            .font(.caption.weight(.semibold))
                            .foregroundColor(accent)
                    } else {
                        Text("\(Int(spiff.currentValue)) of \(Int(spiff.threshold))")
                            .font(.caption)
                            .foregroundColor(AppSettings.darkText)
                    }
                    Spacer()
                    if let payout = spiff.payout_amount, spiff.qualified {
                        Text(String(format: "$%.0f earned", payout))
                            .font(.caption.weight(.semibold))
                            .foregroundColor(accent)
                    }
                }
            }
        }
        .padding()
        .themedCard()
        .overlay(
            RoundedRectangle(cornerRadius: 16)
                .stroke(spiff.qualified ? accent.opacity(0.5) : Color.clear, lineWidth: 1.5)
        )
    }
}

// MARK: - Goal Progress Row

struct GoalProgressRow: View {
    let label: String
    let current: Int
    let target: Int
    @ObservedObject private var theme = AppTheme.shared

    private var fraction: Double {
        guard target > 0 else { return 0 }
        return min(1, Double(current) / Double(target))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(label)
                    .font(.caption.weight(.medium))
                    .foregroundColor(AppSettings.darkText)
                Spacer()
                Text("\(current) / \(target)")
                    .font(.caption.weight(.semibold))
                    .foregroundColor(fraction >= 1 ? AppTheme.successText : AppSettings.darkText)
            }
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(Color.secondary.opacity(0.15))
                    Capsule()
                        .fill(fraction >= 1 ? AppTheme.successText : theme.tint)
                        .frame(width: max(4, geo.size.width * fraction))
                }
            }
            .frame(height: 6)
        }
    }
}

// MARK: - Badge Chip

struct BadgeChip: View {
    let badge: SisuBadge
    @ObservedObject private var theme = AppTheme.shared

    private var tint: Color {
        if let hex = badge.incentive_badges?.color_hex, !hex.isEmpty {
            return Color(hex: hex)
        }
        return theme.tint
    }

    private var symbolName: String {
        switch badge.incentive_badges?.icon_key {
        case "target": return "target"
        case "trophy": return "trophy.fill"
        case "fire": return "flame.fill"
        case "star": return "star.fill"
        case "crown": return "crown.fill"
        case "lightning": return "bolt.fill"
        case "diamond": return "diamond.fill"
        case "rocket": return "arrow.up.forward.circle.fill"
        default: return "medal.fill"
        }
    }

    var body: some View {
        VStack(spacing: 6) {
            ZStack {
                Circle().fill(tint.opacity(0.15)).frame(width: 56, height: 56)
                Image(systemName: symbolName)
                    .font(.system(size: 22))
                    .foregroundColor(tint)
            }
            Text(badge.incentive_badges?.name ?? "Badge")
                .font(.caption2.weight(.medium))
                .foregroundColor(AppSettings.darkText)
                .lineLimit(1)
                .frame(width: 64)
        }
    }
}

// MARK: - Leaderboard Row

struct SisuLeaderboardRow: View {
    let entry: SisuLeaderboardEntry
    let metricLabel: String
    let isMe: Bool
    @ObservedObject private var theme = AppTheme.shared

    private var rankDisplay: String {
        switch entry.rank {
        case 1: return "🥇"
        case 2: return "🥈"
        case 3: return "🥉"
        default: return "\(entry.rank)"
        }
    }

    var body: some View {
        HStack(spacing: 12) {
            Text(rankDisplay)
                .font(.system(size: 16))
                .frame(width: 32)

            VStack(alignment: .leading, spacing: 2) {
                Text(entry.full_name)
                    .font(.subheadline.weight(isMe ? .bold : .medium))
                HStack(spacing: 6) {
                    Text(entry.role.replacingOccurrences(of: "_", with: " ").capitalized)
                        .font(.caption2)
                        .foregroundColor(AppTheme.mutedText)
                    if entry.badge_count > 0 {
                        HStack(spacing: 2) {
                            Image(systemName: "medal.fill").font(.system(size: 9))
                            Text("\(entry.badge_count)").font(.caption2)
                        }
                        .foregroundColor(AppTheme.warningText)
                    }
                }
            }

            Spacer()

            VStack(alignment: .trailing, spacing: 2) {
                Text("\(entry.primary_metric)")
                    .font(.system(size: 18, weight: .bold, design: .rounded))
                    .foregroundColor(entry.rank <= 3 ? AppSettings.darkText : AppTheme.mutedText)
                Text(metricLabel)
                    .font(.caption2).foregroundColor(AppTheme.mutedText)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(isMe ? theme.tint.opacity(0.06) : Color.clear)
    }
}

#Preview {
    SisuView()
}
