import SwiftUI

// MARK: - Company look (Settings → Company look on the web)
//
// The server sends the resolved hex colors in `GET /api/mobile/capabilities` → `look` (lib/company-look.ts `mobileLook`,
// straight from `themeVars`: the one mapping, already contrast-guarded). The app never recomputes colors.
// `colors == nil` means Plain: every accessor below returns exactly the colors the app used before this existed.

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
    /// System tint for the whole app (`.tint`): nil in Plain so system controls stay exactly as they were.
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
    var tabBarFill: Color { isThemed ? color(colors?.primary, plain: Color.black).opacity(0.94) : Color.black.opacity(0.55) }
    /// Selected tab color on the bar.
    var tabSelected: Color { isThemed ? color(colors?.accentFill, plain: AppSettings.brandBlue) : AppSettings.brandBlue }
    var tabUnselected: Color { isThemed ? color(colors?.onPrimary, plain: .white).opacity(0.78) : Color.white.opacity(0.78) }
    /// Muted text: Plain stays `.secondary`; themed cards are light, so use dark ink (never a light gray).
    var mutedText: Color { isThemed ? AppSettings.darkText.opacity(0.72) : .secondary }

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
}

// MARK: - Card style

/// The Sisu panel look: system secondary background in Plain (unchanged); the company's card color when themed.
/// Themed cards are light, so their content is forced to the light color scheme: text stays dark even in a phone's dark mode.
struct ThemedCard: ViewModifier {
    @ObservedObject private var theme = AppTheme.shared
    var radius: CGFloat = 16

    func body(content: Content) -> some View {
        if theme.isThemed {
            content
                .environment(\.colorScheme, .light)
                .background(theme.cardBackground)
                .cornerRadius(radius)
                .overlay(RoundedRectangle(cornerRadius: radius).stroke(theme.cardEdge, lineWidth: 1))
        } else {
            content
                .background(Color(.secondarySystemBackground))
                .cornerRadius(radius)
        }
    }
}

extension View {
    func themedCard(radius: CGFloat = 16) -> some View { modifier(ThemedCard(radius: radius)) }
}
