import CoreImage
import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

// GET / POST /api/canvass/door-card (lib/door-sale-card.ts). Never sent from the offline queue.

private struct SaveCardAnswer: Decodable {
    let state: String
    let when: String?
    let canText: Bool?
}

private struct SaveCardRequest: Encodable {
    let token: String
    let mode: String
}

private struct SaveCardLink: Decodable {
    let url: String?
    let message: String?
}

/// "Save a card for payment", after a door sale is signed on this phone (web twin: components/quotes/DoorCardStep.tsx). The customer
/// scans the code or opens the texted link and saves the card on THEIR phone. While it is open it asks every few seconds whether a
/// card was saved. Skip is always there: a sale never waits for a card.
struct SaveCardStep: View {
    /// The sale's signing link token.
    let token: String
    let onDone: () -> Void

    private enum Busy { case qr, text }
    private static let checkEverySeconds: UInt64 = 4

    @ObservedObject private var theme = AppTheme.shared
    @State private var screen: SaveCardRule.Screen = .checking
    @State private var when = ""
    @State private var canText = false
    @State private var qr: UIImage?
    @State private var busy: Busy?
    @State private var textSent: String?
    @State private var error: String?
    @State private var cannotCheck = false

    var body: some View {
        VStack(spacing: 16) {
            switch screen {
            case .checking:
                if cannotCheck { words("No signal, so a card can’t be saved right now. The sale is safe.") } else { ProgressView() }
            case .ask: ask
            case .saved:
                HStack(spacing: 10) {
                    Image(systemName: "checkmark.circle.fill").foregroundColor(Color(hex: "#15803D")).accessibilityHidden(true)
                    Text("Card saved").foregroundColor(AppSettings.darkText)
                }
                .font(.title2.weight(.bold))
            case .onFile:
                words("This customer already has a card on file, and it pays for this. If that is not this person, tell the office before the work.")
            case .closed:
                words("A card can’t be saved here any more. The office can send the customer a link.")
            case .notOffered: EmptyView()
            }
            if screen == .ask || screen == .checking {
                Button(action: onDone) {
                    Text("Skip").font(.headline).foregroundColor(AppSettings.darkText).underline().frame(maxWidth: .infinity, minHeight: 48)
                }
            } else {
                button("Done", busy: false, action: onDone)
            }
        }
        .task { await watch() }
    }

    @ViewBuilder
    private var ask: some View {
        VStack(spacing: 6) {
            Text("Save a card for payment").font(.title3.weight(.bold)).foregroundColor(AppSettings.darkText)
            words("The customer does this on their own phone. We charge \(when). Nothing today.")
        }
        if let qr {
            CardQRCode(image: qr)
            words("The customer scans this with their phone’s camera.")
        } else {
            button("Show QR code", busy: busy == .qr) { Task { await give(.qr) } }
        }
        if let textSent {
            words(textSent, weight: .semibold)
        } else if canText {
            button("Text the link", busy: busy == .text) { Task { await give(.text) } }
        }
        if let error {
            Text(error).font(.body.weight(.semibold)).foregroundColor(Color(hex: "#B91C1C"))
                .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
        }
        if cannotCheck { words("Can’t check right now if the card was saved. Check your signal.", weight: .semibold) }
    }

    private func words(_ text: String, weight: Font.Weight = .regular) -> some View {
        Text(text).font(.body.weight(weight)).foregroundColor(AppSettings.darkText)
            .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
    }

    private func button(_ title: String, busy isThis: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if isThis { ProgressView().progressViewStyle(CircularProgressViewStyle(tint: theme.onButton)) }
                Text(title).font(.headline).foregroundColor(theme.onButton)
            }
            .frame(maxWidth: .infinity, minHeight: 56)
            .background(theme.buttonFill)
            .cornerRadius(14)
        }
        .buttonStyle(.plain)
        .disabled(busy != nil)
    }

    // MARK: - Actions

    private func give(_ mode: Busy) async {
        guard busy == nil else { return }
        busy = mode
        error = nil
        defer { busy = nil }
        do {
            let data = try await APIClient.post(path: "/api/canvass/door-card", body: SaveCardRequest(token: token, mode: mode == .qr ? "qr" : "text"), timeout: 30, surfaceServerError: true)
            let link = try JSONDecoder().decode(SaveCardLink.self, from: data)
            if let message = link.message { textSent = message }
            if let url = link.url {
                guard let image = CardQRCode.image(for: url) else { error = "Could not draw the QR code. Try again."; return }
                qr = image
            }
        } catch let problem {
            if Task.isCancelled { return }
            if case APIError.serverMessage(let said) = problem {
                error = said
                await check(first: false) // it may be saved or cancelled since
            } else if problem is URLError {
                error = "No signal. Nothing was sent. Check your signal and try again."
            } else {
                error = "That didn’t work. Try again."
            }
        }
    }

    /// Runs only while the step is on screen (SwiftUI cancels it) and ends at the first final answer.
    private func watch() async {
        while !Task.isCancelled {
            await check(first: screen == .checking)
            guard screen == .ask || screen == .checking else { return }
            try? await Task.sleep(nanoseconds: Self.checkEverySeconds * 1_000_000_000)
        }
    }

    private func check(first: Bool) async {
        do {
            var items = [URLQueryItem(name: "token", value: token)]
            if !first { items.append(URLQueryItem(name: "check", value: "1")) }
            let data = try await APIClient.request(path: "/api/canvass/door-card", queryItems: items)
            let answer = try JSONDecoder().decode(SaveCardAnswer.self, from: data)
            cannotCheck = false
            if let when = answer.when { self.when = when }
            if let canText = answer.canText { self.canText = canText }
            screen = SaveCardRule.next(state: answer.state, now: screen)
        } catch let problem {
            if Task.isCancelled { return }
            if case APIError.httpError(let code) = problem, let next = SaveCardRule.refused(status: code, now: screen) {
                screen = next
            } else {
                cannotCheck = true
            }
        }
    }
}

/// The code itself: always black on white (dark mode too), with the screen at full brightness while it shows.
struct CardQRCode: View {
    let image: UIImage
    @State private var brightnessBefore: CGFloat?

    var body: some View {
        Image(uiImage: image)
            .interpolation(.none)
            .resizable()
            .scaledToFit()
            .frame(maxWidth: 280)
            .padding(16)
            .background(Color.white)
            .cornerRadius(16)
            .accessibilityLabel("QR code to save a card")
            .onAppear { brighten() }
            .onDisappear { restore() }
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in restore() }
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in brighten() }
    }

    private func brighten() {
        guard brightnessBefore == nil else { return }
        brightnessBefore = UIScreen.main.brightness
        UIScreen.main.brightness = 1
    }

    private func restore() {
        guard let before = brightnessBefore else { return }
        UIScreen.main.brightness = before
        brightnessBefore = nil
    }

    static func image(for text: String) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let code = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 12, y: 12)),
              let drawn = CIContext().createCGImage(code, from: code.extent) else { return nil }
        return UIImage(cgImage: drawn)
    }
}
