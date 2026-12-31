import SwiftUI
import UIKit

/// "Sign here on my phone" for the door soft wash — the iPhone twin of the web flow (POST /api/canvass/soft-wash/in-person).
/// Step 1 (rep): the customer's OWN email + mobile, with the bold cancellation statement to read out (no tick). The server
/// checks the contact is not a staff member's (`check`). Step 2 (customer, phone handed over): agreement
/// summary, cancellation notice, e-sign notice, optional emailed code, finger signature, printed name, optional photo, Sign.
/// Step 3: "Signed — a copy was emailed to …".
///
/// Double tap: `isBusy` blocks a second request while one is in flight (the server is also idempotent: a second sign returns
/// the first approval). "Already signed" answers are treated as success. Everything is drawn in the LIGHT scheme with dark text.
/// iOS 15 safe: ScrollView/VStack (no Form), UIGraphicsImageRenderer for the PNG, UIImagePickerController for the camera.
struct SoftWashSignHereView: View {
    let token: String
    let soldName: String
    let soldEmail: String
    let soldPhone: String
    /// Offer "Save a card for payment" once signed (the server's `saveCard`; older servers omit it: off).
    let canSaveCard: Bool
    /// Called when the rep taps Done on the success screen (or Close before signing).
    let onFinished: (_ signed: Bool) -> Void

    private enum Step { case loading, contact, sign, done }

    @ObservedObject private var theme = AppTheme.shared
    @State private var step: Step = .loading
    @State private var view: SoftWashInPersonView?
    @State private var loadError: String?

    // Rep step
    @State private var email: String
    @State private var phone: String

    // Customer step
    @State private var consent = false
    @State private var agreed = false
    @State private var typedName: String
    @State private var strokes: [[CGPoint]] = []
    @State private var padSize: CGSize = .zero
    @State private var code = ""
    @State private var codeSentTo: String?
    @State private var photoData: String?
    @State private var showCamera = false

    // Shared
    @State private var isBusy = false
    @State private var isSendingCode = false
    @State private var error: String?
    @State private var signedEmail = ""

    init(token: String, soldName: String, soldEmail: String, soldPhone: String, canSaveCard: Bool = false, onFinished: @escaping (_ signed: Bool) -> Void) {
        self.token = token
        self.soldName = soldName
        self.soldEmail = soldEmail
        self.soldPhone = soldPhone
        self.canSaveCard = canSaveCard
        self.onFinished = onFinished
        _email = State(initialValue: soldEmail.trimmingCharacters(in: .whitespacesAndNewlines))
        _phone = State(initialValue: soldPhone.trimmingCharacters(in: .whitespacesAndNewlines))
        _typedName = State(initialValue: soldName)
    }

    private var ink: Color { AppSettings.darkText }
    private var buttonFill: Color { theme.buttonFill }
    private var codeRequired: Bool { view?.codeRequired ?? true }

    var body: some View {
        NavigationView {
            ZStack {
                Color.white.ignoresSafeArea()
                switch step {
                case .loading: loadingBody
                case .contact: contactBody
                case .sign: signBody
                case .done: doneBody
                }
            }
            .navigationTitle(step == .sign ? "Sign" : "Sign here")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { onFinished(false) }
                        .opacity(step == .done ? 0 : 1)
                        .disabled(isBusy || step == .done)
                }
            }
            .sheet(isPresented: $showCamera) {
                CameraPicker { image in
                    showCamera = false
                    if let image {
                        photoData = Self.jpegDataURL(image)
                        if photoData == nil { error = "That photo could not be used. Take it again or skip it." }
                    }
                }
                .ignoresSafeArea()
            }
        }
        .navigationViewStyle(.stack)
        .environment(\.colorScheme, .light)
        .preferredColorScheme(.light)
        .task { await loadView() }
    }

    // MARK: - Loading

    private var loadingBody: some View {
        VStack(spacing: 16) {
            if let loadError {
                Text(loadError).font(.body).foregroundColor(Color(hex: "#B91C1C")).multilineTextAlignment(.center)
                bigButton("Try again", fill: buttonFill) { Task { await loadView() } }
            } else {
                ProgressView()
                Text("Opening the agreement…").foregroundColor(ink)
            }
        }
        .padding(24)
    }

    // MARK: - Step 1: the rep

    private var contactBody: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text("Before you hand over the phone")
                    .font(.title3.weight(.bold)).foregroundColor(ink)
                labeledField("Homeowner’s own email (required)") {
                    TextField("", text: $email)
                        .keyboardType(.emailAddress)
                        .textContentType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .disableAutocorrection(true)
                }
                labeledField("Homeowner’s mobile") {
                    TextField("", text: $phone)
                        .keyboardType(.phonePad)
                        .textContentType(.telephoneNumber)
                }
                VStack(alignment: .leading, spacing: 8) {
                    Text("Read this to the homeowner:").font(.subheadline.weight(.semibold)).foregroundColor(ink)
                    Text(view?.cancelStatement ?? "")
                        .font(.body.weight(.bold)).foregroundColor(ink)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(14)
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(ink, lineWidth: 2))
                if let error { errorText(error) }
                bigButton(isBusy ? "Checking…" : "Hand the phone to the homeowner", fill: buttonFill, busy: isBusy) { Task { await check() } }
            }
            .padding(20)
        }
    }

    // MARK: - Step 2: the customer

    private var signBody: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                Text("Signing on our representative’s phone")
                    .font(.footnote.weight(.semibold)).foregroundColor(ink).textCase(.uppercase)
                if let v = view { summaryCard(v) }
                if let t = view?.terms, !t.isEmpty { termsCard }
                noticeCard
                consentCard
                if codeRequired { codeCard }
                signatureCard
                photoCard
                CheckRow(isOn: $agreed, text: view?.agreeLabel ?? "I agree to this agreement and I’m signing it now.", tint: buttonFill)
                if let error { errorText(error) }
                bigButton(isBusy ? "Signing…" : "Sign", fill: buttonFill, busy: isBusy) { Task { await sign() } }
                Button {
                    error = nil
                    step = .contact
                } label: {
                    Text("Back (representative)").font(.body.weight(.semibold)).foregroundColor(ink).underline()
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .disabled(isBusy)
            }
            .padding(20)
        }
    }

    private func summaryCard(_ v: SoftWashInPersonView) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(v.title ?? "Soft wash agreement").font(.title3.weight(.bold)).foregroundColor(ink)
            if let n = v.number, !n.isEmpty { Text(n).font(.subheadline).foregroundColor(ink) }
            if let c = v.company?.name, !c.isEmpty { Text(c).font(.body.weight(.semibold)).foregroundColor(ink) }
            if let a = v.address, !a.isEmpty { Text(a).font(.body).foregroundColor(ink) }
            if let s = v.scope, !s.isEmpty { Text(s).font(.body).foregroundColor(ink).fixedSize(horizontal: false, vertical: true) }
            Divider()
            ForEach(v.lines ?? []) { l in
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(l.name).font(.body.weight(.semibold)).foregroundColor(ink)
                        if let d = l.description, !d.isEmpty { Text(d).font(.subheadline).foregroundColor(ink).fixedSize(horizontal: false, vertical: true) }
                    }
                    Spacer(minLength: 8)
                    if let c = l.cents { Text(Self.money(c)).font(.body.weight(.semibold)).foregroundColor(ink) }
                }
            }
            ForEach(v.recurring ?? []) { r in
                VStack(alignment: .leading, spacing: 2) {
                    Text(r.name).font(.body.weight(.semibold)).foregroundColor(ink)
                    if let d = r.detail, !d.isEmpty { Text(d).font(.subheadline).foregroundColor(ink).fixedSize(horizontal: false, vertical: true) }
                }
            }
            ForEach(v.recurringTerms ?? [], id: \.self) { t in
                Text(t).font(.footnote).foregroundColor(ink)
            }
            if let total = v.totalCents, v.hasOneTime != false {
                Divider()
                ForEach(Array((v.autoLines ?? []).enumerated()), id: \.offset) { _, l in
                    totalRow(l.name, Self.money(l.cents))
                }
                if let sub = v.subtotalCents { totalRow("Subtotal", Self.money(sub)) }
                if let d = v.discountCents, d > 0 { totalRow("Discount", "-" + Self.money(d)) }
                ForEach(Array((v.taxRows ?? []).enumerated()), id: \.offset) { _, t in
                    totalRow(t.label, Self.money(t.cents))
                }
                HStack {
                    Text("Total").font(.headline).foregroundColor(ink)
                    Spacer()
                    Text(Self.money(total)).font(.headline).foregroundColor(ink)
                }
            }
            if let due = v.dueText, !due.isEmpty {
                Text(due).font(.subheadline.weight(.semibold)).foregroundColor(ink)
            }
        }
        .cardStyle()
    }

    private func totalRow(_ label: String, _ value: String) -> some View {
        HStack(alignment: .top) {
            Text(label).font(.body).foregroundColor(ink)
            Spacer(minLength: 8)
            Text(value).font(.body).foregroundColor(ink)
        }
    }

    private var termsCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Terms").font(.headline).foregroundColor(ink)
            Text(view?.terms ?? "").font(.subheadline).foregroundColor(ink).fixedSize(horizontal: false, vertical: true)
        }
        .cardStyle()
    }

    private var noticeCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(view?.cancelStatement ?? "")
                .font(.body.weight(.bold)).foregroundColor(ink).fixedSize(horizontal: false, vertical: true)
            if let n = view?.notice {
                Divider()
                Text(n.title ?? "Notice of Cancellation").font(.headline).foregroundColor(ink)
                if let d = n.transactionDate, !d.isEmpty { Text("Date of transaction: \(d)").font(.subheadline).foregroundColor(ink) }
                ForEach(Array((n.paragraphs ?? []).enumerated()), id: \.offset) { _, p in
                    Text(p).font(.subheadline).foregroundColor(ink).fixedSize(horizontal: false, vertical: true)
                }
                if let seller = n.seller, !seller.isEmpty {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(seller, id: \.self) { Text($0).font(.subheadline.weight(.semibold)).foregroundColor(ink) }
                    }
                }
                if let l = n.deadlineLine, !l.isEmpty { Text(l).font(.subheadline.weight(.bold)).foregroundColor(ink).fixedSize(horizontal: false, vertical: true) }
                if let l = n.cancelLine, !l.isEmpty { Text(l).font(.subheadline).foregroundColor(ink).fixedSize(horizontal: false, vertical: true) }
            }
        }
        .cardStyle()
    }

    private var consentCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(view?.disclosure?.heading ?? "Sign electronically").font(.headline).foregroundColor(ink)
            ForEach(Array((view?.disclosure?.paragraphs ?? []).enumerated()), id: \.offset) { _, p in
                Text(p).font(.subheadline).foregroundColor(ink).fixedSize(horizontal: false, vertical: true)
            }
            CheckRow(isOn: $consent, text: view?.disclosure?.checkboxLabel ?? "I agree to sign electronically.", tint: buttonFill)
        }
        .cardStyle()
    }

    private var codeCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Signing code").font(.headline).foregroundColor(ink)
            Text("We’ll email a 6-digit code to the address on file. Type it here to sign.")
                .font(.subheadline).foregroundColor(ink).fixedSize(horizontal: false, vertical: true)
            if let codeSentTo { Text("Code sent to \(codeSentTo). It works for 10 minutes.").font(.subheadline.weight(.semibold)).foregroundColor(ink) }
            bigButton(isSendingCode ? "Sending…" : (codeSentTo == nil ? "Email me a code" : "Send a new code"), fill: buttonFill, busy: isSendingCode) { Task { await sendCode() } }
            labeledField("6-digit code") {
                TextField("", text: $code)
                    .keyboardType(.numberPad)
                    .textContentType(.oneTimeCode)
                    .onChange(of: code) { new in
                        let digits = String(new.filter { $0.isNumber }.prefix(6))
                        if digits != new { code = digits }
                    }
            }
        }
        .cardStyle()
    }

    private var signatureCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            labeledField("Printed name") {
                TextField("", text: $typedName)
                    .textContentType(.name)
                    .disableAutocorrection(true)
            }
            Text("Sign with your finger").font(.subheadline.weight(.semibold)).foregroundColor(ink)
            SignaturePad(strokes: $strokes, size: $padSize)
                .frame(height: 200)
                .background(Color.white)
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(ink, lineWidth: 2))
                .cornerRadius(12)
            Button {
                strokes = []
            } label: {
                Text("Clear signature").font(.body.weight(.semibold)).foregroundColor(ink).underline()
                    .frame(minHeight: 44)
            }
            .disabled(strokes.isEmpty || isBusy)
        }
        .cardStyle()
    }

    @ViewBuilder
    private var photoCard: some View {
        if UIImagePickerController.isSourceTypeAvailable(.camera) {
            VStack(alignment: .leading, spacing: 8) {
                Text("Photo (optional)").font(.headline).foregroundColor(ink)
                if photoData != nil { Text("Photo added.").font(.subheadline.weight(.semibold)).foregroundColor(ink) }
                Button {
                    showCamera = true
                } label: {
                    Text(photoData == nil ? "Take a photo" : "Take it again")
                        .font(.body.weight(.semibold)).foregroundColor(ink)
                        .frame(maxWidth: .infinity, minHeight: 52)
                        .background(Color.white)
                        .overlay(RoundedRectangle(cornerRadius: 12).stroke(ink, lineWidth: 2))
                }
                .disabled(isBusy)
                if photoData != nil {
                    Button { photoData = nil } label: {
                        Text("Remove photo").font(.body).foregroundColor(ink).underline().frame(minHeight: 44)
                    }
                }
            }
            .cardStyle()
        }
    }

    // MARK: - Step 3

    @ViewBuilder
    private var doneBody: some View {
        if canSaveCard {
            ScrollView {
                VStack(spacing: 18) {
                    signedWords
                    SaveCardStep(token: token) { onFinished(true) }
                }
                .padding(24)
                .frame(maxWidth: .infinity)
            }
        } else {
            VStack(spacing: 18) {
                Spacer()
                signedWords
                Spacer()
                bigButton("Done", fill: buttonFill) { onFinished(true) }
            }
            .padding(24)
        }
    }

    @ViewBuilder
    private var signedWords: some View {
        Image(systemName: "checkmark.circle.fill").font(.system(size: 72)).foregroundColor(AppTheme.successText)
        Text(signedEmail.isEmpty ? "Signed" : "Signed — a copy was emailed to \(signedEmail)")
            .font(.title3.weight(.bold)).foregroundColor(ink).multilineTextAlignment(.center)
        Text("Hand the phone back to your representative.").font(.body).foregroundColor(ink).multilineTextAlignment(.center)
    }

    // MARK: - Actions

    @MainActor
    private func loadView() async {
        loadError = nil
        do {
            let v = try await APIClient.softWashInPersonView(token: token)
            view = v
            if v.already == true {
                signedEmail = email
                step = .done
            } else if v.fingerprint == nil {
                loadError = "Could not open the agreement. Try again."
            } else if step == .loading {
                step = .contact
            }
        } catch let e as SoftWashInPersonError {
            loadError = e.message
        } catch {
            loadError = "No connection. Check your signal and try again."
        }
    }

    @MainActor
    private func check() async {
        guard !isBusy else { return }
        error = nil
        let em = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard em.contains("@"), em.contains(".") else { error = "Enter the homeowner’s own email"; return }
        isBusy = true
        defer { isBusy = false }
        do {
            _ = try await APIClient.softWashInPerson(request(action: "check", email: em))
            email = em
            step = .sign
        } catch let e as SoftWashInPersonError {
            error = e.message
        } catch {
            self.error = "No connection. Check your signal and try again."
        }
    }

    @MainActor
    private func sendCode() async {
        guard !isSendingCode, !isBusy else { return }
        error = nil
        isSendingCode = true
        defer { isSendingCode = false }
        do {
            let r = try await APIClient.softWashInPerson(request(action: "code", email: email))
            codeSentTo = r.sentTo ?? "your email"
        } catch let e as SoftWashInPersonError {
            error = e.message
        } catch {
            self.error = "No connection. Try again."
        }
    }

    @MainActor
    private func sign() async {
        guard !isBusy, let v = view, let fingerprint = v.fingerprint, let disclosure = v.disclosure else { return }
        error = nil
        let name = typedName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard name.count >= 2 else { error = "Type your full name to sign"; return }
        guard let png = Self.signaturePNG(strokes: strokes, size: padSize) else { error = "Sign with your finger in the box"; return }
        guard consent else { error = "Please tick the box to agree to sign electronically"; return }
        let digits = code.filter { $0.isNumber }
        if codeRequired && digits.count != 6 { error = "Type the 6-digit code from your email"; return }
        guard agreed else { error = "Please tick the box to agree"; return }
        isBusy = true
        defer { isBusy = false }
        var body = request(action: "sign", email: email)
        body.consent = SoftWashInPersonRequest.Consent(accepted: true, version: disclosure.version)
        body.code = digits.count == 6 ? digits : nil
        body.photo = photoData
        body.typedName = name
        body.selectedIds = v.selectedIds ?? []
        body.fingerprint = fingerprint
        body.agreed = true
        body.signature = png
        do {
            // `already: true` (a double tap, or the link path won) is also a success: the server returns the first approval.
            _ = try await APIClient.softWashInPerson(body)
            signedEmail = email
            step = .done
        } catch let e as SoftWashInPersonError {
            error = e.message
            // The quote changed while the customer read it: reload so the next Sign uses the new fingerprint.
            if e.changed {
                await loadView()
                if let loadError { self.error = "This quote was just updated, and it could not be reloaded: \(loadError)" }
            }
        } catch {
            self.error = "No connection. Check your signal and tap Sign again."
        }
    }

    private func request(action: String, email: String) -> SoftWashInPersonRequest {
        let ph = phone.trimmingCharacters(in: .whitespacesAndNewlines)
        return SoftWashInPersonRequest(action: action, token: token, customerEmail: email, customerPhone: ph.isEmpty ? nil : ph)
    }

    // MARK: - Small views and helpers

    private func errorText(_ text: String) -> some View {
        Text(text).font(.body.weight(.semibold)).foregroundColor(Color(hex: "#B91C1C"))
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isStaticText)
    }

    private func labeledField<Content: View>(_ label: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(.subheadline.weight(.semibold)).foregroundColor(ink)
            content()
                .font(.body)
                .foregroundColor(ink)
                .padding(.horizontal, 12)
                .frame(minHeight: 50)
                .background(Color.white)
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(ink.opacity(0.7), lineWidth: 1.5))
        }
    }

    private func bigButton(_ title: String, fill: Color, busy: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Spacer()
                if busy { ProgressView().progressViewStyle(CircularProgressViewStyle(tint: AppTheme.disabledButtonText)) }
                Text(title).font(.headline).foregroundColor(busy ? AppTheme.disabledButtonText : theme.onButton)
                Spacer()
            }
            .frame(minHeight: 56)
            .background(busy ? AppTheme.disabledButtonFill : fill)
            .cornerRadius(14)
        }
        .disabled(busy)
    }

    static func money(_ cents: Int) -> String {
        let f = NumberFormatter()
        f.numberStyle = .currency
        f.currencyCode = "USD"
        f.maximumFractionDigits = cents % 100 == 0 ? 0 : 2
        return f.string(from: NSNumber(value: Double(cents) / 100)) ?? "$\(cents / 100)"
    }

    /// The finger drawing as an opaque white PNG data URL, 600 px wide (the server accepts a PNG under 400,000 characters).
    static func signaturePNG(strokes: [[CGPoint]], size: CGSize) -> String? {
        guard size.width > 20, size.height > 20, strokes.contains(where: { !$0.isEmpty }) else { return nil }
        let outW: CGFloat = 600
        let k = outW / size.width
        let outSize = CGSize(width: outW, height: (size.height * k).rounded())
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let image = UIGraphicsImageRenderer(size: outSize, format: format).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: outSize))
            let c = ctx.cgContext
            UIColor.black.setStroke()
            c.setLineWidth(3 * k)
            c.setLineCap(.round)
            c.setLineJoin(.round)
            for s in strokes {
                guard let first = s.first else { continue }
                c.move(to: CGPoint(x: first.x * k, y: first.y * k))
                if s.count == 1 {
                    c.addLine(to: CGPoint(x: first.x * k + 0.1, y: first.y * k))
                } else {
                    for p in s.dropFirst() { c.addLine(to: CGPoint(x: p.x * k, y: p.y * k)) }
                }
                c.strokePath()
            }
        }
        guard let data = image.pngData() else { return nil }
        let b64 = data.base64EncodedString()
        return b64.count <= 380_000 ? "data:image/png;base64," + b64 : nil
    }

    /// The camera photo, shrunk to at most 1280 px on the long side and JPEG-compressed under the server's ~3.4 MB limit.
    static func jpegDataURL(_ image: UIImage) -> String? {
        let longest = max(image.size.width, image.size.height)
        let scale = longest > 1280 ? 1280 / longest : 1
        let target = CGSize(width: (image.size.width * scale).rounded(), height: (image.size.height * scale).rounded())
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let small = UIGraphicsImageRenderer(size: target, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: target)) }
        for q in [0.7, 0.5, 0.3] as [CGFloat] {
            if let data = small.jpegData(compressionQuality: q) {
                let b64 = data.base64EncodedString()
                if b64.count <= 3_400_000 { return "data:image/jpeg;base64," + b64 }
            }
        }
        return nil
    }
}

// MARK: - Pieces

private extension View {
    /// A white card with a dark edge: always light, dark text.
    func cardStyle() -> some View {
        self.padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.white)
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(AppSettings.darkText.opacity(0.35), lineWidth: 1.5))
            .cornerRadius(14)
    }
}

/// A big tick row (44pt+ tap target) with dark text.
private struct CheckRow: View {
    @Binding var isOn: Bool
    let text: String
    let tint: Color

    var body: some View {
        Button {
            isOn.toggle()
        } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: isOn ? "checkmark.square.fill" : "square")
                    .font(.system(size: 30))
                    .foregroundColor(isOn ? tint : AppSettings.darkText)
                Text(text)
                    .font(.body)
                    .foregroundColor(AppSettings.darkText)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue(isOn ? "ticked" : "not ticked")
    }
}

/// The finger-signature box: strokes are kept as points in the box's own coordinates (the PNG is made from them on Sign).
private struct SignaturePad: View {
    @Binding var strokes: [[CGPoint]]
    @Binding var size: CGSize
    @State private var drawing = false

    var body: some View {
        GeometryReader { geo in
            ZStack {
                Color.white
                Path { path in
                    for s in strokes {
                        guard let first = s.first else { continue }
                        path.move(to: first)
                        if s.count == 1 {
                            path.addLine(to: CGPoint(x: first.x + 0.1, y: first.y))
                        } else {
                            for p in s.dropFirst() { path.addLine(to: p) }
                        }
                    }
                }
                .stroke(Color.black, style: StrokeStyle(lineWidth: 3, lineCap: .round, lineJoin: .round))
            }
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { value in
                        let p = CGPoint(x: min(max(value.location.x, 0), geo.size.width), y: min(max(value.location.y, 0), geo.size.height))
                        if drawing, !strokes.isEmpty {
                            strokes[strokes.count - 1].append(p)
                        } else {
                            strokes.append([p])
                            drawing = true
                        }
                    }
                    .onEnded { _ in drawing = false }
            )
            .onAppear { size = geo.size }
            .onChange(of: geo.size) { size = $0 }
        }
    }
}

/// The camera (UIImagePickerController). Only offered when a camera exists.
private struct CameraPicker: UIViewControllerRepresentable {
    let onFinish: (UIImage?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onFinish: onFinish) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let onFinish: (UIImage?) -> Void
        init(onFinish: @escaping (UIImage?) -> Void) { self.onFinish = onFinish }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            onFinish(info[.originalImage] as? UIImage)
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { onFinish(nil) }
    }
}

/// The system share sheet ("Send link").
struct ShareSheet: UIViewControllerRepresentable {
    let items: [Any]
    func makeUIViewController(context: Context) -> UIActivityViewController { UIActivityViewController(activityItems: items, applicationActivities: nil) }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
