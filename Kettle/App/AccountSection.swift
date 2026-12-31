import AuthenticationServices
import SwiftUI

/// Name, sign out and delete account: at the bottom of the main screens.
struct AccountSection: View {
    let me: Me
    @Environment(Session.self) private var session
    @Environment(TripController.self) private var trips
    @State private var renaming = false
    @State private var newName = ""
    @State private var confirmDelete = false
    @State private var deleteWithoutApple = false
    @Environment(\.authorizationController) private var apple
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
                Task { await confirmWithApple() }
            }
        } message: {
            Text("This takes you out of all your groups and deletes your account and trips from the server. Apple will ask you to confirm, so that \(Config.appName) can be disconnected from your Apple Account. Saved places on this phone stay until you delete them.")
        }
        .alert("Couldn't confirm with Apple", isPresented: $deleteWithoutApple) {
            Button("Delete anyway", role: .destructive) { Task { await delete(appleCode: nil) } }
            Button("Keep my account", role: .cancel) {}
        } message: {
            Text("Your account can still be deleted. You'd then remove \(Config.appName) from your Apple Account yourself: we'll show you how.")
        }
        if showsTesting { DebugSection() }
    }

    /// Apple's screen gives a one-time code, good for five minutes, which only the Worker can use. Cancelling it deletes nothing.
    private func confirmWithApple() async {
        isLeaving = true
        defer { isLeaving = false }
        do {
            let result = try await apple.performRequest(ASAuthorizationAppleIDProvider().createRequest())
            guard case .appleID(let credential) = result, let data = credential.authorizationCode,
                  let code = String(data: data, encoding: .utf8) else { return deleteWithoutApple = true }
            await delete(appleCode: code)
        } catch ASAuthorizationError.canceled {
            return
        } catch {
            deleteWithoutApple = true
        }
    }

    private func delete(appleCode: String?) async {
        // The account's trip is deleted with it. If that fails, both carry on.
        if await session.deleteAccount(appleCode: appleCode) { trips.stopLocally() }
    }

    private var pushStatus: PushStatus { session.liveActivities.status }
}
