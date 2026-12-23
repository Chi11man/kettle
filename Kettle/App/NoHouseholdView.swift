import SwiftUI

/// Signed in but in no household yet: start one, or join with an invite code or link.
struct NoHouseholdView: View {
    let me: Me
    @Environment(Session.self) private var session
    @State private var householdName = ""
    @State private var code = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Invite code or link", text: $code)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                    Button("Join") { Task { await session.join(code: code) } }
                        .disabled(InviteCode.extract(from: code) == nil || session.isBusy)
                } header: {
                    Text("Join a household")
                } footer: {
                    Text("Ask someone in the household to tap Invite and send you the link or code.")
                }

                Section {
                    TextField("Name, like Home", text: $householdName)
                    Button("Start household") { Task { await session.createHousehold(name: householdName) } }
                        .disabled(DisplayName.clean(householdName) == nil || session.isBusy)
                } header: {
                    Text("Or start a new one")
                } footer: {
                    Text("Then invite the people you live with.")
                }

                PlacesSection()
                AccountSection(me: me)
            }
            .navigationTitle("Hi, \(me.user.displayName)")
            .onAppear(perform: takePendingCode)
            .onChange(of: session.pendingInviteCode) { takePendingCode() }
        }
    }

    /// A code from an invite link fills the field; joining still takes a tap on Join.
    private func takePendingCode() {
        if let pending = session.pendingInviteCode { code = pending }
    }
}
