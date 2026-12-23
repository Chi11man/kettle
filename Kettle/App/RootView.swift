import SwiftUI

/// Picks the screen for where the person is: signed out, naming themselves, without a household, or in one.
struct RootView: View {
    @Environment(Session.self) private var session
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            if session.server == nil {
                ContentUnavailableView("\(Config.appName) can't start", systemImage: "exclamationmark.triangle",
                                       description: Text(APIError.noServer.localizedDescription))
            } else {
                switch session.phase {
                case .loading:
                    ProgressView()
                case .signedOut:
                    SignInView()
                case .needsName:
                    NameView()
                case .signedIn(let me):
                    if let household = me.household {
                        HouseholdView(me: me, household: household)
                    } else {
                        NoHouseholdView(me: me)
                    }
                case .unavailable(let message):
                    ContentUnavailableView {
                        Label("Can't reach \(Config.appName)", systemImage: "wifi.slash")
                    } description: {
                        Text(message)
                    } actions: {
                        Button("Try again") { Task { await session.refresh() } }
                    }
                }
            }
        }
        .task { await session.refresh() }
        .onChange(of: scenePhase) { _, newPhase in
            if newPhase == .active { Task { await session.refresh() } } // e.g. someone joined meanwhile
        }
        .alert(Config.appName, isPresented: errorShown) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(session.errorMessage ?? "")
        }
    }

    private var errorShown: Binding<Bool> {
        Binding(get: { session.errorMessage != nil }, set: { if !$0 { session.errorMessage = nil } })
    }
}
