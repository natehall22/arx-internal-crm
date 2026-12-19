import SwiftUI
import SafariServices

/// "Sell soft wash" from a canvass pin — the iPhone twin of the web canvass sheet. It calls the SAME server tool
/// (POST /api/canvass/soft-wash → sellSoftWashAtPin). The rep confirms name / email / phone, picks the wash day from the
/// soft wash sub's open days, keeps the standard price or types a bigger one for a very large house, then the homeowner
/// signs with a finger on the signing page, opened in an in-app browser. iOS 15 safe (NavigationView, no ShareLink).
///
/// Double tap / retry: `isSelling` blocks a second tap, and the request key is kept for the same answers while the sheet
/// is open, so a retry after a lost answer gets the same quote and link back (the server keys the sale on it).
struct SoftWashSellSheet: View {
    let leadId: String
    let address: String
    let setup: SoftWashSetup

    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var email: String
    @State private var phone: String
    @State private var date = ""
    @State private var bigHouse = false
    @State private var customPrice = ""
    @State private var isSelling = false
    @State private var error: String?
    @State private var signingURL: URL?
    @State private var showSigning = false
    @State private var linkCopied = false
    @State private var saleSummary: String?
    @State private var keyAnswers = ""
    @State private var requestKey = UUID().uuidString.lowercased()

    init(leadId: String, address: String, setup: SoftWashSetup, name: String, email: String, phone: String) {
        self.leadId = leadId
        self.address = address
        self.setup = setup
        _name = State(initialValue: name)
        _email = State(initialValue: email)
        _phone = State(initialValue: phone)
    }

    private var standardCents: Int { setup.priceCents ?? 30000 }

    private func money(_ cents: Int) -> String {
        let f = NumberFormatter()
        f.numberStyle = .currency
        f.currencyCode = "USD"
        f.maximumFractionDigits = cents % 100 == 0 ? 0 : 2
        return f.string(from: NSNumber(value: Double(cents) / 100)) ?? "$\(cents / 100)"
    }

    var body: some View {
        NavigationView {
            Form {
                if let saleSummary, let signingURL {
                    Section {
                        Text("Saved. Hand the phone to the homeowner to sign with a finger.")
                            .foregroundColor(.primary)
                        Text(saleSummary).foregroundColor(.primary)
                        Button {
                            showSigning = true
                        } label: {
                            Text("Open the signing page").fontWeight(.semibold).frame(maxWidth: .infinity)
                        }
                        .foregroundColor(.white)
                        .listRowBackground(Color.blue)
                        Button {
                            UIPasteboard.general.string = signingURL.absoluteString
                            linkCopied = true
                        } label: {
                            Text(linkCopied ? "Link copied — paste it in a text" : "Copy link (to text it)")
                        }
                    }
                } else {
                    if !address.isEmpty {
                        Section { Text(address).foregroundColor(.primary) }
                    }
                    Section("Homeowner") {
                        TextField("Name", text: $name).textContentType(.name)
                        TextField("Email (the pay link goes here)", text: $email)
                            .textContentType(.emailAddress)
                            .keyboardType(.emailAddress)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        TextField("Phone", text: $phone).textContentType(.telephoneNumber).keyboardType(.phonePad)
                    }
                    Section("Wash day") {
                        if setup.days.isEmpty {
                            Text("No open days — ask the office").foregroundColor(.primary)
                        } else {
                            Picker("Day", selection: $date) {
                                Text("Pick a day").tag("")
                                ForEach(setup.days, id: \.self) { d in Text(d.label).tag(d.date) }
                            }
                        }
                    }
                    Section("Price") {
                        Toggle("Very large house — custom price", isOn: $bigHouse)
                        if bigHouse {
                            TextField("Price (at least \(money(standardCents)))", text: $customPrice).keyboardType(.decimalPad)
                        } else {
                            Text("\(money(standardCents)) (most houses) · due after the wash").foregroundColor(.primary)
                        }
                    }
                    if let error {
                        Section { Text(error).foregroundColor(.red).font(.footnote) }
                    }
                    Section {
                        Button {
                            Task { await sell() }
                        } label: {
                            HStack {
                                Spacer()
                                if isSelling { ProgressView() } else { Text("Sell soft wash").fontWeight(.semibold) }
                                Spacer()
                            }
                        }
                        .disabled(isSelling)
                        .foregroundColor(.white)
                        .listRowBackground(isSelling ? Color(hex: "#78716C") : Color.blue)
                    }
                }
            }
            .navigationTitle("Sell soft wash")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
            }
            .sheet(isPresented: $showSigning) {
                if let signingURL { SafariView(url: signingURL).ignoresSafeArea() }
            }
        }
        .navigationViewStyle(.stack)
    }

    private func sell() async {
        guard !isSelling else { return }
        error = nil
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedEmail = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let trimmedPhone = phone.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmedName.count >= 2 else { error = "Enter the homeowner’s name"; return }
        guard trimmedEmail.contains("@"), trimmedEmail.contains(".") else { error = "Enter the homeowner’s email (the pay link goes there)"; return }
        guard !date.isEmpty else { error = "Pick the wash day"; return }
        var priceCents: Int? = nil
        if bigHouse {
            let cleaned = customPrice.replacingOccurrences(of: "$", with: "").replacingOccurrences(of: ",", with: "").trimmingCharacters(in: .whitespaces)
            guard let dollars = Double(cleaned), Int((dollars * 100).rounded()) >= standardCents else {
                error = "A big house price can’t be less than \(money(standardCents))"
                return
            }
            priceCents = Int((dollars * 100).rounded())
        }
        // Same answers = same sale (a retry); changed answers = a new key.
        let answers = [trimmedName, trimmedPhone, trimmedEmail, date, priceCents.map(String.init) ?? ""].joined(separator: "|")
        if answers != keyAnswers {
            keyAnswers = answers
            requestKey = UUID().uuidString.lowercased()
        }
        isSelling = true
        defer { isSelling = false }
        do {
            let r = try await APIClient.sellSoftWash(SoftWashSaleRequest(
                leadId: leadId, name: trimmedName, phone: trimmedPhone.isEmpty ? nil : trimmedPhone,
                email: trimmedEmail, date: date, priceCents: priceCents, requestKey: requestKey
            ))
            guard let url = URL(string: r.url) else { error = "Could not open the signing page. Try again."; return }
            saleSummary = "\(r.dateLabel ?? r.date) · \(money(r.priceCents)) · due after the wash"
            signingURL = url
            showSigning = true
        } catch let e as APIError {
            error = e.errorDescription ?? "Could not finish the sale. Try again."
        } catch {
            self.error = "No connection. Check your signal and tap Sell again."
        }
    }
}

/// The signing page in an in-app browser (the homeowner signs there; closing it returns to the sheet).
struct SafariView: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> SFSafariViewController { SFSafariViewController(url: url) }
    func updateUIViewController(_ controller: SFSafariViewController, context: Context) {}
}
