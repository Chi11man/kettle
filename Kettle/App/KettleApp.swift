import SwiftUI

@main
struct KettleApp: App {
    @State private var session = Session()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(session)
                // Invite links: the Worker's /join page opens <bundle id>://join?code=… (see project.yml).
                .onOpenURL { session.open($0) }
        }
    }
}
