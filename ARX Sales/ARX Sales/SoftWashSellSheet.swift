import SwiftUI

/// "Sell soft wash" from a canvass pin — the iPhone twin of the web canvass sheet. It calls the SAME server tool
/// (POST /api/canvass/soft-wash → sellSoftWashAtPin). The rep confirms name / email / phone, picks the wash day from the
/// soft wash sub's open days, keeps the standard price or types a bigger one for a very large house, then the homeowner
/// signs with a finger: either "Sign here on my phone" (SoftWashSignHereView, the in-person path: the customer's own email,
/// e-sign consent, optional code and photo) or "Send link" (they sign on their own phone).
/// iOS 15 safe (NavigationView, no ShareLink).
///
/// Double tap / retry: `isSelling` blocks a second tap, and the request key is kept for the same answers while the sheet
/// is open, so a retry after a lost answer gets the same quote and link back (the server keys the sale on it).
struct SoftWashSellSheet: View {
    let leadId: String
    let address: String
    let setup: SoftWashSetup

    @Environment(\.dismiss) private var dismiss
    @ObservedObject private var theme = AppTheme.shared
    @State private var name: String
    @State private var email: String
    @State private var phone: String
    @State private var date = ""
    @State private var bigHouse = false
    @State private var customPrice = ""
    @State private var isSelling = false
    @State private var error: String?
    @State private var signingURL: URL?
    @State private var showSignHere = false
    @State private var showShare = false
    @State private var signedInPerson = false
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

    /// The quote link's token, from the `/q/<token>` URL the sale answered with.
    private static func token(from url: URL) -> String {
        let parts = url.path.split(separator: "/").map(String.init)
        if let i = parts.firstIndex(of: "q"), i + 1 < parts.count { return parts[i + 1] }
        return parts.last ?? ""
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
                        Text("Saved. How will the homeowner sign?")
                            .foregroundColor(.primary)
                        Text(saleSummary).foregroundColor(.primary)
                        Button {
                            showSignHere = true
                        } label: {
                            Text("Sign here on my phone").fontWeight(.semibold).frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .foregroundColor(theme.onAccent)
                        .listRowBackground(theme.accentGradient)
                        Button {
                            showShare = true
                        } label: {
                            Text("Send link (they sign on their phone)").fontWeight(.semibold).frame(maxWidth: .infinity, minHeight: 44)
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
                        Picker("Price", selection: $bigHouse) {
                            Text("Standard \(money(standardCents))").tag(false)
                            Text("Bigger house").tag(true)
                        }
                        .pickerStyle(.segmented)
                        if bigHouse {
                            TextField("Price for this house (\(money(standardCents)) or more)", text: $customPrice).keyboardType(.decimalPad)
                        } else {
                            Text("\(money(standardCents)) · due after the wash").foregroundColor(.primary)
                        }
                    }
                    if let error {
                        Section { Text(error).foregroundColor(AppTheme.errorText).font(.footnote) }
                    }
                    Section {
                        Button {
                            Task { await sell() }
                        } label: {
                            HStack {
                                Spacer()
                                if isSelling {
                                    ProgressView().tint(AppTheme.disabledButtonText)
                                } else {
                                    Text("Sell soft wash").fontWeight(.semibold)
                                }
                                Spacer()
                            }
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(SolidButtonStyle())
                        .disabled(isSelling)
                        .foregroundColor(isSelling ? AppTheme.disabledButtonText : theme.onAccent)
                        .listRowBackground(Group {
                            if isSelling { AppTheme.disabledButtonFill } else { theme.accentGradient }
                        })
                    }
                }
            }
            .navigationTitle("Sell soft wash")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
            }
            .sheet(isPresented: $showShare) {
                if let signingURL { ShareSheet(items: [signingURL]) }
            }
            .fullScreenCover(isPresented: $showSignHere, onDismiss: { if signedInPerson { dismiss() } }) {
                if let signingURL {
                    SoftWashSignHereView(
                        token: Self.token(from: signingURL),
                        soldName: name,
                        soldEmail: email,
                        soldPhone: phone,
                        canSaveCard: setup.saveCard == true,
                        onFinished: { signed in
                            signedInPerson = signed
                            showSignHere = false
                        }
                    )
                }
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
        } catch let e as APIError {
            error = e.errorDescription ?? "Could not finish the sale. Try again."
        } catch {
            self.error = "No connection. Check your signal and tap Sell again."
        }
    }
}
