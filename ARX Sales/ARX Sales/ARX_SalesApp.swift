//
//  ARX_SalesApp.swift
//  ARX Sales
//
//  Created by Nathan Hall on 5/16/26.
//

import SwiftUI

@main
struct ARX_SalesApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @ObservedObject private var gate = SessionGate.shared
    @AppStorage(AppSettings.Keys.colorScheme) private var colorSchemeRaw = ColorSchemeSetting.system.rawValue

    private var preferredScheme: ColorScheme? {
        (ColorSchemeSetting(rawValue: colorSchemeRaw) ?? .system).preferredColorScheme
    }

    var body: some Scene {
        WindowGroup {
            Group {
                switch gate.phase {
                case .checking:
                    CheckingView()
                case .signedOut:
                    AuthView()
                case .code:
                    TwoStepCodeView()
                case .setUp(let mustFinish, let startNow):
                    TwoStepSetUpView(mustFinish: mustFinish, startNow: startNow)
                case .offerLock:
                    AppLockOfferView()
                case .main:
                    ContentView()
                }
            }
            .preferredColorScheme(preferredScheme)
            // Restores the sign-in and listens for auth changes (once for the whole app). SessionGate decides the screen.
            .task { gate.start() }
        }
    }
}
