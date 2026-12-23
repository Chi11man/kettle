import SwiftUI

@main
struct KettleApp: App {
    /// APNs registration at launch: Live Activity push-to-start tokens depend on it.
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @State private var session: Session
    @State private var trips: TripController
    @State private var places = Places()
    @State private var welcome = Welcome()

    init() {
        let session = Session()
        _session = State(initialValue: session)
        _trips = State(initialValue: TripController(session: session))
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(session)
                .environment(trips)
                .environment(places)
                .environment(welcome)
                // Invite links: the Worker's /join page opens <bundle id>://join?code=… (see project.yml).
                .onOpenURL { session.open($0) }
        }
    }
}
