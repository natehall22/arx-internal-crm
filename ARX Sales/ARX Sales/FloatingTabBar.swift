import SwiftUI

enum AppTab: String, CaseIterable, Identifiable {
    case dashboard
    case sisu
    case canvass
    case opportunities
    case measure
    case partners

    var id: String { rawValue }

    var title: String {
        switch self {
        case .dashboard: return "Dashboard"
        case .sisu: return "Sisu"
        case .canvass: return "Canvass"
        case .opportunities: return "Opportunities"
        case .measure: return "Measure"
        case .partners: return "Partners"
        }
    }

    var systemImage: String {
        switch self {
        case .dashboard: return "chart.bar.fill"
        case .sisu: return "flame.fill"
        case .canvass: return "map.fill"
        case .opportunities: return "briefcase.fill"
        case .measure: return "ruler.fill"
        case .partners: return "person.2.fill"
        }
    }
}

/// Tab-bar / nav-settings icon. Sisu uses the cut S mark; other tabs keep SF Symbols.
struct AppTabIcon: View {
    let tab: AppTab

    var body: some View {
        if tab == .sisu {
            Image(decorative: "SisuMark")
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(width: 18, height: 18)
        } else {
            Image(systemName: tab.systemImage)
        }
    }
}

/// Which screen opens on launch. Sisu/Dashboard also swap the nav "hub" slot;
/// Canvass-as-home only changes the launch tab — Sisu stays in the bar.
enum HomeScreenSetting: String, CaseIterable {
    case canvass
    case sisu
    case dashboard

    var tab: AppTab {
        switch self {
        case .canvass: return .canvass
        case .sisu: return .sisu
        case .dashboard: return .dashboard
        }
    }

    var label: String {
        switch self {
        case .canvass: return "Canvass"
        case .sisu: return "Sisu"
        case .dashboard: return "Dashboard"
        }
    }

    /// Tab shown in the Sisu/Dashboard nav slot. Canvass never steals that slot.
    var hubTab: AppTab {
        switch self {
        case .canvass, .sisu: return .sisu
        case .dashboard: return .dashboard
        }
    }
}

struct TabBarConfig: Codable, Equatable {
    struct Entry: Codable, Equatable {
        var tab: String
        var visible: Bool
    }
    var order: [Entry]

    static let `default` = TabBarConfig(order: [
        .init(tab: AppTab.dashboard.rawValue, visible: true),
        .init(tab: AppTab.canvass.rawValue, visible: true),
        .init(tab: AppTab.opportunities.rawValue, visible: true),
        .init(tab: AppTab.measure.rawValue, visible: true),
        .init(tab: AppTab.partners.rawValue, visible: true),
    ])

    static func load(from raw: String) -> TabBarConfig {
        guard let data = raw.data(using: .utf8),
              let decoded = try? JSONDecoder().decode(TabBarConfig.self, from: data) else {
            return .default
        }
        return decoded.sanitized()
    }

    /// Drop unknown tabs and re-insert required tabs — survives partial @AppStorage corruption.
    func sanitized() -> TabBarConfig {
        var seen = Set<String>()
        var cleaned: [Entry] = []
        for entry in order {
            guard AppTab(rawValue: entry.tab) != nil, !seen.contains(entry.tab) else { continue }
            seen.insert(entry.tab)
            cleaned.append(entry)
        }
        // Partners is required too: a saved tab-bar config from before it existed must still show it.
        for required in [AppTab.dashboard, .canvass, .partners] {
            if !seen.contains(required.rawValue) {
                let index: Int
                switch required {
                case .dashboard: index = 0
                case .canvass: index = min(1, cleaned.count)
                default: index = min(2, cleaned.count)
                }
                cleaned.insert(.init(tab: required.rawValue, visible: true), at: index)
                seen.insert(required.rawValue)
            }
        }
        return TabBarConfig(order: cleaned.isEmpty ? Self.default.order : cleaned)
    }

    func saveRaw() -> String {
        guard let data = try? JSONEncoder().encode(self),
              let str = String(data: data, encoding: .utf8) else { return "" }
        return str
    }

    func resolvedTabs(capabilities: MobileAppCapabilities?, homeScreen: HomeScreenSetting = .canvass) -> [AppTab] {
        var result: [AppTab] = []
        for entry in order where entry.visible {
            guard let storedTab = AppTab(rawValue: entry.tab) else { continue }
            // Hub slot: stored dashboard/sisu always renders the active hub (Sisu or Dashboard).
            let tab = (storedTab == .dashboard || storedTab == .sisu) ? homeScreen.hubTab : storedTab
            guard !result.contains(tab) else { continue }
            switch tab {
            case .dashboard, .sisu, .canvass, .partners:
                result.append(tab)
            case .opportunities:
                if capabilities?.opportunitiesTab == true { result.append(tab) }
            case .measure:
                if capabilities?.measureTab == true { result.append(tab) }
            }
        }
        if !result.contains(homeScreen.hubTab) { result.insert(homeScreen.hubTab, at: 0) }
        if !result.contains(.canvass) { result.insert(.canvass, at: min(1, result.count)) }
        // Put the launch-home tab first in the bar for a clear "home" affordance.
        if let idx = result.firstIndex(of: homeScreen.tab), idx != 0 {
            result.remove(at: idx)
            result.insert(homeScreen.tab, at: 0)
        }
        return result
    }
}

struct FloatingTabBar: View {
    @Binding var selectedTab: AppTab
    let tabs: [AppTab]
    var onSearch: (() -> Void)? = nil
    @ObservedObject private var theme = AppTheme.shared

    var body: some View {
        HStack(spacing: 2) {
            ForEach(tabs) { tab in
                tabButton(tab)
            }
            if let onSearch {
                searchButton(action: onSearch)
            }
        }
        .padding(.horizontal, 4)
        .padding(.vertical, 8)
        .background {
            Capsule()
                .fill(.ultraThinMaterial)
                .overlay(Capsule().fill(theme.tabBarFill))
                .shadow(color: .black.opacity(0.28), radius: 12, y: 4)
        }
        .padding(.horizontal, 8)
        .padding(.bottom, 12)
    }

    private func tabButton(_ tab: AppTab) -> some View {
        let isSelected = selectedTab == tab
        return Button {
            guard selectedTab != tab else { return }
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            withAnimation(.easeInOut(duration: 0.2)) { selectedTab = tab }
        } label: {
            VStack(spacing: 3) {
                AppTabIcon(tab: tab)
                    .font(.system(size: 18, weight: .semibold))
                Text(tab.title)
                    .font(.system(size: 10, weight: .semibold))
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                    .allowsTightening(true)
            }
            .foregroundColor(isSelected ? theme.onAccent : theme.tabUnselected)
            .padding(.horizontal, 2)
            .frame(minWidth: 44, maxWidth: .infinity, minHeight: 44)
            .background {
                if isSelected { Capsule().fill(theme.accent) }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private func searchButton(action: @escaping () -> Void) -> some View {
        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            action()
        } label: {
            VStack(spacing: 3) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 18, weight: .semibold))
                Text("Search")
                    .font(.system(size: 10, weight: .semibold))
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            .foregroundColor(theme.tabUnselected)
            .frame(minWidth: 44, maxWidth: .infinity, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Search address")
    }
}
