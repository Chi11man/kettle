import SwiftUI

/// Name, sign out and delete account: at the bottom of the main screens.
struct AccountSection: View {
    let me: Me
    @Environment(Session.self) private var session
    @Environment(TripController.self) private var trips
    @State private var renaming = false
    @State private var newName = ""
    @State private var confirmDelete = false
    @State private var isLeaving = false
    @AppStorage(DebugSection.key) private var showsTesting = false
    @State private var taps = 0

    var body: some View {
        Section {
            Button("Change name") {
                newName = me.user.displayName
                renaming = true
            }
            Button("Sign out") {
                isLeaving = true
                Task {
                    defer { isLeaving = false }
                    // A trip under way ends first, so the others don't wait on it.
                    await session.signOut(ending: await trips.stopForSignOut())
                }
            }
            Button("Delete account", role: .destructive) { confirmDelete = true }
        } header: {
            Text("Account")
        } footer: {
            VStack(alignment: .leading, spacing: 6) {
                Text("Signed in with Apple as \(me.user.displayName).")
                    .onTapGesture { // five taps show or hide the testing tools
                        taps += 1
                        if taps >= 5 { taps = 0; showsTesting.toggle() }
                    }
                // Debug: whether the Worker can start Live Activities on this phone.
                Text(pushStatus.summary)
                    .foregroundStyle(pushStatus.isRegistered ? Color.secondary : Color.orange)
                if pushStatus.notifications == .refused {
                    Text("Notifications are off for \(Config.appName) in Settings.")
                }
            }
        }
        .disabled(session.isBusy || isLeaving || trips.phase == .starting) // a trip being started can't be ended yet
        .alert("Your name", isPresented: $renaming) {
            TextField("First name", text: $newName)
            Button("Save") { Task { await session.rename(to: newName) } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("What people in your groups see.")
        }
        .confirmationDialog("Delete your \(Config.appName) account?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete account", role: .destructive) {
                Task {
                    // The account's trip is deleted with it. If that fails, both carry on.
                    if await session.deleteAccount() { trips.stopLocally() }
                }
            }
        } message: {
            Text("This takes you out of all your groups and deletes your account and trips from the server. Saved places on this phone stay until you delete them.")
        }
        if showsTesting { DebugSection() }
    }

    private var pushStatus: PushStatus { session.liveActivities.status }
}
