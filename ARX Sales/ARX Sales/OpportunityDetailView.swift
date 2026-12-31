import SwiftUI
import Combine

// MARK: - Opportunity Detail View
// Shown when a closer/inspector opens an opportunity.
// Key sections: status header, inspection outcome, LiDAR measurements, proposals.

struct OpportunityDetailView: View {
    let opportunity: Opportunity

    @StateObject private var vm: OpportunityDetailVM
    @State private var activeScanType: ScanType? = nil
    @State private var selectedProposal: Proposal? = nil
    @Environment(\.dismiss) private var dismiss
    @ObservedObject private var theme = AppTheme.shared

    init(opportunity: Opportunity) {
        self.opportunity = opportunity
        _vm = StateObject(wrappedValue: OpportunityDetailVM(opportunityId: opportunity.id))
    }

    var body: some View {
        List {
            // MARK: Header
            Section {
                headerCard
            }

            // MARK: Next Step
            if let next = vm.nextStepLabel {
                Section {
                    HStack(spacing: 12) {
                        Image(systemName: "arrow.right.circle.fill")
                            .foregroundColor(theme.tint).font(.title3)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Next Step").font(.caption).foregroundColor(AppTheme.mutedText)
                            Text(next).font(.subheadline.weight(.semibold))
                        }
                    }
                    .padding(.vertical, 4)
                }
            }

            // MARK: Inspection
            if let outcome = opportunity.inspectionOutcomeLabel {
                Section("Inspection") {
                    FormValueRow(label: "Outcome", value: outcome)
                    if let notes = opportunity.inspection_notes, !notes.isEmpty {
                        Text(notes).font(.caption).foregroundColor(AppTheme.mutedText)
                    }
                    if let date = opportunity.inspection_date {
                        FormValueRow(label: "Date", value: friendlyDate(date))
                    }
                }
            }

            // MARK: LiDAR Measurements
            Section {
                if vm.measurementsUnavailable {
                    Text("Measurements aren't available for your account.")
                        .font(.subheadline).foregroundColor(AppTheme.mutedText)
                } else if vm.isLoadingMeasurements && vm.measurements.isEmpty && vm.measurementsLoadError == nil {
                    HStack {
                        ProgressView()
                        Text("Loading measurements…")
                            .font(.subheadline).foregroundColor(AppTheme.mutedText)
                    }
                } else {
                    if vm.measurements.isEmpty && vm.measurementsLoadError == nil {
                        Text("No measurements yet")
                            .font(.subheadline).foregroundColor(AppTheme.mutedText)
                    } else {
                        ForEach(vm.measurements) { m in
                            MeasurementSummaryRow(measurement: m)
                        }
                    }
                    if vm.measurementsLoadError != nil {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Couldn't load measurements.")
                                .font(.subheadline)
                                .foregroundColor(AppTheme.errorText)
                            Button("Retry") {
                                Task { await vm.loadMeasurements() }
                            }
                            .font(.subheadline.weight(.semibold))
                            .foregroundColor(theme.tint)
                            .frame(minWidth: 44, minHeight: 44, alignment: .leading)
                        }
                    }
                }
            } header: {
                Text("Measurements")
            } footer: {
                // Scan action buttons
                HStack(spacing: 12) {
                    Button {
                        activeScanType = .roof
                    } label: {
                        Label("Scan Roof", systemImage: "house.fill")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 10)
                            .background(theme.accentGradient)
                            .foregroundColor(theme.onAccent)
                            .cornerRadius(10)
                    }
                    Button {
                        activeScanType = .siding
                    } label: {
                        Label("Scan Siding", systemImage: "square.split.2x1.fill")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 10)
                            .background(Color.white)
                            .foregroundColor(theme.tint)
                            .overlay(RoundedRectangle(cornerRadius: 10).stroke(theme.tint, lineWidth: 1))
                            .cornerRadius(10)
                    }
                }
                .padding(.top, 12)
            }

            // MARK: Proposals
            Section("Proposals") {
                if vm.isLoadingProposals {
                    HStack {
                        ProgressView()
                        Text("Loading…").font(.subheadline).foregroundColor(AppTheme.mutedText)
                    }
                } else if vm.proposals.isEmpty {
                    Text("No proposals yet")
                        .font(.subheadline).foregroundColor(AppTheme.mutedText)
                } else {
                    ForEach(vm.proposals) { p in
                        Button { selectedProposal = p } label: {
                            ProposalRow(proposal: p)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(opportunity.displayName)
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $selectedProposal) { proposal in
            ProposalDetailSheet(proposal: proposal)
                .mediumSheetPresentation()
        }
        .fullScreenCover(item: $activeScanType, onDismiss: {
            activeScanType = nil
        }) { scanType in
            CaptureGuidanceView(
                scanType: scanType,
                address: opportunity.address_text ?? "",
                opportunityId: opportunity.id
            ) { _ in
                activeScanType = nil
                // Reload measurements after a scan is saved
                Task { await vm.loadMeasurements() }
            }
        }
        .task { await vm.loadAll() }
    }

    // MARK: - Header Card

    private var headerCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text(opportunity.address_text ?? "No address")
                        .font(.subheadline.weight(.medium))
                    if let closer = opportunity.closerName {
                        Text("Closer: \(closer)")
                            .font(.caption).foregroundColor(AppTheme.mutedText)
                    }
                }
                Spacer()
                StatusBadge(label: opportunity.statusLabel, hex: opportunity.statusColor)
            }

            ReferredByRow(opportunityId: opportunity.id, partnerId: opportunity.referral_partner_id)

            if let phone = opportunity.lead_phone, !phone.isEmpty {
                HStack(spacing: 6) {
                    Image(systemName: "phone.fill").foregroundColor(AppTheme.successText).font(.caption)
                    Text(phone).font(.caption)
                    Spacer()
                    Button {
                        if let url = URL(string: "tel:\(phone.filter { $0.isNumber })") {
                            UIApplication.shared.open(url)
                        }
                    } label: {
                        Text("Call").font(.caption.weight(.semibold))
                            .padding(.horizontal, 10).padding(.vertical, 4)
                            .background(Color.green.opacity(0.15))
                            .foregroundColor(AppTheme.successText)
                            .cornerRadius(8)
                    }
                }
            }
        }
        .padding(.vertical, 4)
    }

    // MARK: - Helpers

    private func friendlyDate(_ isoString: String) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let date = f.date(from: isoString) ?? ISO8601DateFormatter().date(from: isoString)
        guard let date else { return isoString }
        let df = DateFormatter()
        df.dateStyle = .medium
        df.timeStyle = .short
        return df.string(from: date)
    }
}

// MARK: - Measurement Summary Row

struct MeasurementSummaryRow: View {
    let measurement: SavedMeasurement
    @ObservedObject private var theme = AppTheme.shared
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                let isRoof = measurement.scanTypeLabel == "Roof"
                Label(measurement.scanTypeLabel,
                      systemImage: isRoof ? "house.fill" : "square.split.2x1.fill")
                    .font(.caption.weight(.semibold))
                    .foregroundColor(theme.tint)
                Spacer()
                if let dateStr = measurement.created_at,
                   let date = MeasurementListDateParsing.parse(dateStr) {
                    Text(date, style: .date).font(.caption2).foregroundColor(AppTheme.mutedText)
                }
            }
            HStack(spacing: 12) {
                if let sq = measurement.total_squares {
                    Label(String(format: "%.2f sq", sq), systemImage: "square.grid.2x2")
                }
                if let area = measurement.total_area_sqft {
                    Label("\(Int(area)) ft²", systemImage: "ruler")
                }
                if measurement.usedLiDAR {
                    Label("LiDAR", systemImage: "lidar.scanner").foregroundColor(theme.tint)
                }
            }
            .font(.caption2).foregroundColor(AppTheme.mutedText)
        }
        .padding(.vertical, 2)
    }
}

// MARK: - Proposal Model + Row

struct Proposal: Decodable, Identifiable {
    let id: String
    let proposal_number: String?
    let status: String?
    let title: String?
    let total_price: Double?
    let created_at: String?

    var statusLabel: String { status?.capitalized ?? "Draft" }
    var statusColor: Color {
        switch status {
        case "accepted": return AppTheme.successText
        case "rejected": return AppTheme.errorText
        case "sent":     return Color(hex: "#1E40AF")
        default:         return AppTheme.mutedText
        }
    }
}

struct ProposalRow: View {
    let proposal: Proposal
    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 4) {
                Text(proposal.title ?? "Proposal \(proposal.proposal_number ?? "")")
                    .font(.subheadline.weight(.medium))
                    .foregroundColor(AppSettings.darkText)
                if let total = proposal.total_price {
                    Text(String(format: "$%.2f", total))
                        .font(.caption).foregroundColor(AppTheme.mutedText)
                }
            }
            Spacer()
            Text(proposal.statusLabel)
                .font(.caption.weight(.semibold))
                .foregroundColor(proposal.statusColor)
            Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold))
                .foregroundColor(AppTheme.mutedText)
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
    }
}

// MARK: - Proposal Detail Sheet

struct ProposalDetailSheet: View {
    let proposal: Proposal
    @Environment(\.dismiss) private var dismiss

    /// Full editing (line items, PDF, send/sign flow) lives on the web CRM —
    /// this opens it in Safari. The rep may need to sign in there separately;
    /// the iOS session doesn't carry over to an external browser.
    private var webURL: URL? {
        URL(string: "\(APIClient.baseURL)/proposals/\(proposal.id)")
    }

    var body: some View {
        NavigationView {
            Form {
                Section("Proposal") {
                    FormValueRow(label: "Title", value: proposal.title ?? "Proposal \(proposal.proposal_number ?? "")")
                    if let number = proposal.proposal_number, !number.isEmpty {
                        FormValueRow(label: "Number", value: number)
                    }
                    FormValueRow(label: "Status", value: proposal.statusLabel)
                    if let total = proposal.total_price {
                        FormValueRow(label: "Total", value: String(format: "$%.2f", total))
                    }
                    if let created = proposal.created_at {
                        FormValueRow(label: "Created", value: friendlyDate(created))
                    }
                }
                if let webURL {
                    Section {
                        Button {
                            UIApplication.shared.open(webURL)
                        } label: {
                            Label("Open in Web CRM", systemImage: "safari")
                        }
                    } footer: {
                        Text("Full editing, PDF, and send/sign happen on the web CRM. You may need to sign in there separately.")
                    }
                }
            }
            .navigationTitle("Proposal")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }

    private func friendlyDate(_ iso: String) -> String {
        guard let date = MeasurementListDateParsing.parse(iso) else { return iso }
        let formatter = DateFormatter()
        formatter.dateStyle = .medium
        formatter.timeStyle = .short
        return formatter.string(from: date)
    }
}

/// Rows whose `opportunity_id` matches this opportunity. Missing ids are dropped.
func measurementsForOpportunity(_ rows: [SavedMeasurement], opportunityId: String) -> [SavedMeasurement] {
    rows.filter { row in
        guard let rowId = row.opportunity_id, !rowId.isEmpty else { return false }
        return rowId.caseInsensitiveCompare(opportunityId) == .orderedSame
    }
}

// MARK: - Detail ViewModel

class OpportunityDetailVM: ObservableObject {
    let opportunityId: String

    @Published var measurements: [SavedMeasurement] = []
    @Published var proposals: [Proposal] = []
    @Published var isLoadingMeasurements = true
    @Published var measurementsLoadError: String? = nil
    @Published var measurementsUnavailable = false
    @Published var isLoadingProposals = false
    private var measurementsLoadInFlight = false

    // Simplified next-step logic — mirrors the web app's computed state
    var nextStepLabel: String? {
        nil  // expanded in future iteration
    }

    init(opportunityId: String) {
        self.opportunityId = opportunityId
    }

    @MainActor
    func loadAll() async {
        await withTaskGroup(of: Void.self) { group in
            group.addTask { await self.loadMeasurements() }
            group.addTask { await self.loadProposals() }
        }
    }

    @MainActor
    func loadMeasurements() async {
        guard !measurementsLoadInFlight else { return }
        measurementsLoadInFlight = true
        defer { measurementsLoadInFlight = false }
        if measurements.isEmpty {
            measurementsLoadError = nil
            isLoadingMeasurements = true
        }
        do {
            let all = try await APIClient.measurementList()
            measurements = measurementsForOpportunity(all, opportunityId: opportunityId)
            measurementsLoadError = nil
            measurementsUnavailable = false
            isLoadingMeasurements = false
        } catch is CancellationError {
            return
        } catch let urlError as URLError where urlError.code == .cancelled {
            return
        } catch APIError.httpError(let code) where code == 403 || code == 404 {
            measurementsUnavailable = true
            measurementsLoadError = nil
            isLoadingMeasurements = false
        } catch {
            measurementsLoadError = "Couldn't load measurements."
            isLoadingMeasurements = false
        }
    }

    @MainActor
    func loadProposals() async {
        isLoadingProposals = true
        struct Response: Decodable { let proposals: [Proposal]? }
        if let data = try? await APIClient.request(
            path: "/api/opportunities/\(opportunityId)/proposals"
        ), let decoded = try? JSONDecoder().decode(Response.self, from: data) {
            proposals = decoded.proposals ?? []
        }
        isLoadingProposals = false
    }
}
