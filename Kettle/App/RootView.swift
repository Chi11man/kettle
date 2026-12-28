import SwiftUI

/// Picks the screen for where the person is: getting started (see `Onboarding`), or on the main screen.
struct RootView: View {
    @Environment(Session.self) private var session
    @Environment(Places.self) private var places
    @Environment(Welcome.self) private var welcome
    @Environment(TripController.self) private var trips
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
                    if step(nil) == .intro { IntroView() } else { SignInView() }
                case .needsName:
                    NameView()
                case .signedIn(let me):
                    if let again = welcome.replay {
                        switch again {
                        case .notifications: NotificationsStepView()
                        case .home: HomeStepView()
                        default: IntroView()
                        }
                    } else if let household = me.household {
                        switch step(me) {
                        case .notifications: NotificationsStepView()
                        case .home: HomeStepView()
                        default: HouseholdView(me: me, household: household)
                        }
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
        .onChange(of: session.phase) { _, phase in
            // Someone who has signed in doesn't need the introduction after signing out.
            if case .signedIn = phase { welcome.shown.introSeen = true }
        }
        .onChange(of: scenePhase) { _, newPhase in
            guard newPhase == .active else { return }
            places.load()
            trips.wake()
            Task { await session.refresh() } // e.g. someone joined meanwhile
        }
        .alert(Config.appName, isPresented: errorShown) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(session.errorMessage ?? "")
        }
    }

    private func step(_ me: Me?) -> Onboarding.Step {
        welcome.shown.next(signedIn: me != nil, inHousehold: me?.household != nil,
                           notifications: session.liveActivities.status.notifications,
                           // Places that can't be read yet: don't ask for a Home that may well be there.
                           hasHome: places.list.home != nil || !places.loaded)
    }

    private var errorShown: Binding<Bool> {
        Binding(get: { session.errorMessage != nil }, set: { if !$0 { session.errorMessage = nil } })
    }
}
