import SwiftUI

@main
struct KettleApp: App {
    @State private var session: Session
    @State private var trips: TripController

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
                // Invite links: the Worker's /join page opens <bundle id>://join?code=… (see project.yml).
                .onOpenURL { session.open($0) }
        }
    }
}
