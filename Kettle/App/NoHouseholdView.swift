import SwiftUI

/// Signed in but in no household yet: create one, or join with an invite code or link.
struct NoHouseholdView: View {
    let me: Me
    @Environment(Session.self) private var session
    @State private var householdName = "Home"
    @State private var code = ""

    var body: some View {
        NavigationStack {
            Form {
                // Whoever came by an invite link wants to join: that goes first.
                if session.pendingInviteCode != nil {
                    join
                    create
                } else {
                    create
                    join
                }

                PlacesSection()
                AccountSection(me: me)
            }
            .navigationTitle("Hi, \(me.user.displayName)")
            .onAppear(perform: takePendingCode)
            .onChange(of: session.pendingInviteCode) { takePendingCode() }
        }
    }

    private var create: some View {
        Section {
            TextField("Name, like Home", text: $householdName)
            Button("Create household") { Task { await session.createHousehold(name: householdName) } }
                .disabled(DisplayName.clean(householdName) == nil || session.isBusy)
        } header: {
            Text("Create a household")
        } footer: {
            Text("For the first person. Then you can invite the people you live with.")
        }
    }

    private var join: some View {
        Section {
            TextField("Invite code or link", text: $code)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
            Button("Join") { Task { await session.join(code: code) } }
                .disabled(InviteCode.extract(from: code) == nil || session.isBusy)
        } header: {
            Text("Join with an invite code")
        } footer: {
            Text("Ask someone in the household to tap Invite someone and send you the link or code.")
        }
    }

    /// A code from an invite link fills the field; joining still takes a tap on Join.
    private func takePendingCode() {
        if let pending = session.pendingInviteCode { code = pending }
    }
}
