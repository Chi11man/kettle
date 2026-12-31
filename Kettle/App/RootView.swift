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
                    } else if !me.groups.isEmpty {
                        switch step(me) {
                        case .notifications: NotificationsStepView()
                        case .home: HomeStepView()
                        default: MainView(me: me)
                        }
                    } else {
                        NoGroupView(me: me)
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
        .alert(session.removal?.title ?? "", isPresented: removalShown, presenting: session.removal) { notice in
            if notice.mainChoices.isEmpty {
                Button("OK") { Task { await session.removalSeen() } }
            } else { // no way past it without choosing
                ForEach(notice.mainChoices) { group in
                    Button(group.name) { Task { await session.removalSeen(newMain: group.id) } }
                }
            }
        } message: { notice in
            Text(notice.message)
        }
        .onChange(of: session.removal, initial: true) { _, notice in
            for id in notice?.groupIds ?? [] { trips.left(group: id) } // the Worker has already stopped sharing it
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
        .alert("Account deleted", isPresented: deletedShown, presenting: session.accountDeleted) { _ in
            Button("OK", role: .cancel) {}
        } message: {
            Text($0.message)
        }
        .alert(Config.appName, isPresented: errorShown) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(session.errorMessage ?? "")
        }
    }

    private func step(_ me: Me?) -> Onboarding.Step {
        welcome.shown.next(signedIn: me != nil, inGroup: me?.groups.isEmpty == false,
                           notifications: session.liveActivities.status.notifications,
                           // Places that can't be read yet: don't ask for a Home that may well be there.
                           hasHome: places.list.home != nil || !places.loaded)
    }

    /// Only its buttons close it: they say what happens next.
    private var removalShown: Binding<Bool> {
        Binding(get: { session.removal != nil }, set: { _ in })
    }

    private var errorShown: Binding<Bool> {
        Binding(get: { session.errorMessage != nil }, set: { if !$0 { session.errorMessage = nil } })
    }

    private var deletedShown: Binding<Bool> {
        Binding(get: { session.accountDeleted != nil }, set: { if !$0 { session.accountDeleted = nil } })
    }
}
