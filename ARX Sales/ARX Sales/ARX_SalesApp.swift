//
//  ARX_SalesApp.swift
//  ARX Sales
//
//  Created by Nathan Hall on 5/16/26.
//

import SwiftUI
import Supabase

@main
struct ARX_SalesApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @State private var isAuthenticated = false
    @AppStorage(AppSettings.Keys.colorScheme) private var colorSchemeRaw = ColorSchemeSetting.system.rawValue

    private var preferredScheme: ColorScheme? {
        (ColorSchemeSetting(rawValue: colorSchemeRaw) ?? .system).preferredColorScheme
    }

    var body: some Scene {
        WindowGroup {
            Group {
                if isAuthenticated {
                    ContentView()
                } else {
                    AuthView()
                }
            }
            .preferredColorScheme(preferredScheme)
            .task {
                // Listen for auth state changes (sign in / sign out / token refresh).
                // `initialSession` is always emitted first — required for restored sessions on cold start.
                for await state in supabase.auth.authStateChanges {
                    switch state.event {
                    case .initialSession, .signedIn:
                        if let session = state.session, !session.isExpired {
                            let userId = session.user.id.uuidString.lowercased()
                            await OfflineLeadQueueBridge.shared.configure(forUserId: userId)
                            isAuthenticated = true
                            // Not awaited: a slow request must not stall the auth-state loop.
                            Task { await OrgConfig.refresh() }
                            // Push permission only after sign-in (never unexplained cold-launch prompt).
                            PushManager.shared.requestAuthorizationAfterSignIn()
                        } else {
                            await OfflineLeadQueueBridge.shared.configure(forUserId: nil)
                            isAuthenticated = false
                        }
                    case .tokenRefreshed:
                        if let session = state.session, !session.isExpired {
                            let userId = session.user.id.uuidString.lowercased()
                            await OfflineLeadQueueBridge.shared.configure(forUserId: userId)
                            isAuthenticated = true
                        } else {
                            isAuthenticated = false
                            await OfflineLeadQueueBridge.shared.configure(forUserId: nil)
                        }
                    case .userUpdated:
                        if let session = state.session {
                            isAuthenticated = !session.isExpired
                        } else {
                            isAuthenticated = false
                        }
                    case .signedOut, .userDeleted:
                        await PushManager.shared.unregisterOnSignOut()
                        SisuContestsModel.clearCaches()
                        isAuthenticated = false
                        await OfflineLeadQueueBridge.shared.configure(forUserId: nil)
                    case .passwordRecovery, .mfaChallengeVerified:
                        break
                    }
                }
            }
        }
    }
}
