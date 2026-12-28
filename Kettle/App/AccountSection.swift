import SwiftUI

/// Name, leave, sign out and delete account: at the bottom of the main screens.
struct AccountSection: View {
    let me: Me
    @Environment(Session.self) private var session
    @Environment(TripController.self) private var trips
    @State private var renaming = false
    @State private var newName = ""
    @State private var confirmLeave = false
    @State private var confirmDelete = false
    @AppStorage(DebugSection.key) private var showsTesting = false
    @State private var taps = 0

    var body: some View {
        Section {
            Button("Change name") {
                newName = me.user.displayName
                renaming = true
            }
            if let household = me.household {
                Button("Leave \(household.name)", role: .destructive) { confirmLeave = true }
            }
            Button("Sign out") {
                Task {
                    await trips.cancel(keepTrying: false) // a trip under way ends first, so the others don't wait on it
                    trips.stopLocally()
                    await session.signOut()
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
        .disabled(session.isBusy)
        .alert("Your name", isPresented: $renaming) {
            TextField("First name", text: $newName)
            Button("Save") { Task { await session.rename(to: newName) } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("What people in your household see.")
        }
        .confirmationDialog(leaveTitle, isPresented: $confirmLeave, titleVisibility: .visible) {
            Button("Leave", role: .destructive) {
                Task {
                    await trips.cancel(keepTrying: false)
                    trips.stopLocally()
                    await session.leaveHousehold()
                }
            }
        } message: {
            Text(leaveMessage)
        }
        .confirmationDialog("Delete your \(Config.appName) account?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete account", role: .destructive) {
                Task {
                    trips.stopLocally() // the account's trip is deleted with it
                    await session.deleteAccount()
                }
            }
        } message: {
            Text("This takes you out of your household and deletes your account and trips from the server. Saved places on this phone stay until you delete them.")
        }
        if showsTesting { DebugSection() }
    }

    private var pushStatus: PushStatus { session.liveActivities.status }

    private var leaveTitle: String { "Leave \(me.household?.name ?? "the household")?" }

    private var leaveMessage: String {
        guard let household = me.household else { return "" }
        if household.members.count <= 1 {
            return "You're the only one in \(household.name), so it will be deleted."
        }
        return "You'll stop seeing their trips and they'll stop seeing yours. To come back, you'll need a new invite."
    }
}
