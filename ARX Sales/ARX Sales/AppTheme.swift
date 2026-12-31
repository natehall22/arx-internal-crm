import Combine
import SwiftUI
import UIKit

// MARK: - Company look (Settings → Company look on the web)
//
// The server sends the resolved hex colors in `GET /api/mobile/capabilities` → `look` (lib/company-look.ts `mobileLook`,
// straight from `themeVars`: the one mapping, already contrast-guarded). The app never recomputes colors.
// `colors == nil` means Plain: accessors use the app's default colors (brand blue `#2563EB`, solid muted gray).

/// Wire shape of `look`. Every key is optional so an older/newer server never breaks capabilities decoding.
struct CompanyLookPayload: Codable, Equatable {
    struct Colors: Codable, Equatable {
        let page: String?
        let cardTop: String?
        let card: String?
        let cardDeep: String?
        let edge: String?
        let primary: String?
        let primaryTo: String?
        let onPrimary: String?
        let heading: String?
        let accentFill: String?
        let accentFillMid: String?
        let accentFillTo: String?
        let onAccent: String?
    }

    let preset: String?
    let colors: Colors?
}

/// Read at launch and on foreground (ContentView), cached per signed-in user for offline launches.
/// Views observe it with `@ObservedObject private var theme = AppTheme.shared`.
@MainActor
final class AppTheme: ObservableObject {
    static let shared = AppTheme()

    @Published private(set) var colors: CompanyLookPayload.Colors?

    private static func cacheKey(userId: String) -> String { "settings.companyLook." + userId }

    private init() {}

    /// Themed only when the server sent a usable primary color; anything else stays Plain.
    var isThemed: Bool {
        guard let c = colors, let p = c.primary, !p.isEmpty else { return false }
        return true
    }

    /// Offline / before the first response: the last look this user saw (a different user on a shared phone starts Plain).
    func loadCached(userId: String) {
        guard let data = UserDefaults.standard.data(forKey: Self.cacheKey(userId: userId)),
              let payload = try? JSONDecoder().decode(CompanyLookPayload.self, from: data) else {
            colors = nil
            return
        }
        colors = payload.colors
    }

    /// A good server answer replaces what is shown and what is cached (Plain included: an admin switching back to Plain sticks).
    func apply(_ payload: CompanyLookPayload?, userId: String?) {
        colors = payload?.colors
        guard let userId else { return }
        if let payload, let data = try? JSONEncoder().encode(payload) {
            UserDefaults.standard.set(data, forKey: Self.cacheKey(userId: userId))
        } else {
            // Older server without `look`: that is Plain.
            UserDefaults.standard.removeObject(forKey: Self.cacheKey(userId: userId))
        }
    }

    private func color(_ hex: String?, plain: Color) -> Color {
        guard isThemed, let hex, !hex.isEmpty else { return plain }
        return Color(hex: hex)
    }

    // MARK: Accessors (Plain values are today's)

    /// Buttons, selected states and links on light cards: the company's main color (dark enough to read on a card).
    var tint: Color { color(colors?.heading ?? colors?.primary, plain: AppSettings.brandBlue) }
    /// System tint for the whole app (`.tint`): nil in Plain so system controls keep the default look.
    var systemTint: Color? { isThemed ? tint : nil }
    /// Fill of a primary button and the text that reads on it.
    var buttonFill: Color { color(colors?.primary, plain: AppSettings.brandBlue) }
    var onButton: Color { color(colors?.onPrimary, plain: .white) }
    /// Gold-style accent (selected tab, highlights) and the text on it.
    var accent: Color { color(colors?.accentFill, plain: AppSettings.brandBlue) }
    var onAccent: Color { color(colors?.onAccent, plain: .white) }
    /// Card surface. Plain = the system secondary background, as before.
    var cardBackground: Color { isThemed ? color(colors?.card, plain: Color(.secondarySystemBackground)) : Color(.secondarySystemBackground) }
    var cardEdge: Color { color(colors?.edge, plain: Color.clear) }
    /// Tab bar base: the company's main color (Plain keeps the black glass).
    var tabBarFill: Color { isThemed ? color(colors?.primary, plain: Color.black).opacity(0.94) : Color.black.opacity(0.82) }
    var tabUnselected: Color { isThemed ? color(colors?.onPrimary, plain: .white) : Color.white }
    /// Solid dark gray on light cards, Plain and themed. One definition for every view.
    static let mutedText = Color(hex: "#57534E")
    var mutedText: Color { Self.mutedText }

    /// Main-color panel (headers, balance card). Plain = a flat brand blue.
    var panelGradient: LinearGradient {
        let from = color(colors?.primary, plain: AppSettings.brandBlue)
        let to = color(colors?.primaryTo ?? colors?.primary, plain: AppSettings.brandBlue)
        return LinearGradient(gradient: Gradient(colors: [from, to]), startPoint: .topLeading, endPoint: .bottomTrailing)
    }

    /// Gold button/chip gradient, as on the web (three stops). Plain = flat brand blue.
    var accentGradient: LinearGradient {
        let a = color(colors?.accentFill, plain: AppSettings.brandBlue)
        let b = color(colors?.accentFillMid ?? colors?.accentFill, plain: AppSettings.brandBlue)
        let c = color(colors?.accentFillTo ?? colors?.accentFill, plain: AppSettings.brandBlue)
        return LinearGradient(gradient: Gradient(colors: [a, b, c]), startPoint: .topLeading, endPoint: .bottomTrailing)
    }

    /// Solid neutrals for disabled controls, placeholders, and status chips. Never faded with `.opacity`.
    static let disabledButtonFill = Color(hex: "#E7E5E4")
    static let disabledButtonText = AppSettings.darkText
    static let fieldPlaceholder = Color(hex: "#4A4A46")
    static let statusBadgeText = AppSettings.darkText
    /// Dark status text on light surfaces. Never use system `.green` / `.orange` / `.red`.
    static let successText = Color(hex: "#166534")
    static let warningText = Color(hex: "#9A3412")
    static let errorText = Color(hex: "#B91C1C")
    /// Darker green fill so white swipe-action icons pass.
    static let successFill = Color(hex: "#166534")

    /// Light wash of a status color so `statusBadgeText` reads on every opportunity status.
    static func statusBadgeFill(hex: String) -> Color {
        let ui = UIColor(Color(hex: hex))
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard ui.getRed(&r, green: &g, blue: &b, alpha: &a) else { return Color(hex: "#F2F2F7") }
        let t: CGFloat = 0.22
        return Color(red: Double(r * t + (1 - t)), green: Double(g * t + (1 - t)), blue: Double(b * t + (1 - t)))
    }
}

/// Primary action: `accentGradient` + `onAccent`. Disabled is a solid neutral fill with dark text.
struct AccentPrimaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    @ObservedObject private var theme = AppTheme.shared

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundColor(isEnabled ? theme.onAccent : AppTheme.disabledButtonText)
            .background {
                if isEnabled { theme.accentGradient } else { AppTheme.disabledButtonFill }
            }
            .cornerRadius(12)
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

/// Custom-drawn buttons: press scale only. `.plain` fades a disabled label.
struct SolidButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
    }
}

// MARK: - Card style

/// The Sisu panel look: system secondary background in Plain; the company's card color when themed.
/// Cards are always light (background AND content are rendered in the light color scheme), so dark text is readable
/// even when the phone is in dark mode.
struct ThemedCard: ViewModifier {
    @ObservedObject private var theme = AppTheme.shared
    var radius: CGFloat = 16

    func body(content: Content) -> some View {
        content
            .background(theme.cardBackground)
            .cornerRadius(radius)
            .overlay(RoundedRectangle(cornerRadius: radius).stroke(theme.cardEdge, lineWidth: 1))
            .environment(\.colorScheme, .light)
    }
}

extension View {
    func themedCard(radius: CGFloat = 16) -> some View { modifier(ThemedCard(radius: radius)) }
}
