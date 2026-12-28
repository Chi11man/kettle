import SwiftUI

/// Creating a group, or joining one with an invite code or link.
struct AddGroupSections: View {
    /// Suggested for the first group only.
    var suggestedName = ""
    var done: () -> Void = {}
    @Environment(Session.self) private var session
    @State private var name = ""
    @State private var code = ""

    var body: some View {
        // Whoever came by an invite link wants to join: that goes first.
        SwiftUI.Group {
            if session.pendingInviteCode != nil {
                join
                create
            } else {
                create
                join
            }
        }
        .onAppear {
            if name.isEmpty { name = suggestedName }
            takePendingCode()
        }
        .onChange(of: session.pendingInviteCode) { takePendingCode() }
    }

    private var create: some View {
        Section {
            TextField("Name, like Home", text: $name)
            Button("Create group") { Task { if await session.createGroup(name: name) { done() } } }
                .disabled(DisplayName.clean(name) == nil || session.isBusy)
        } header: {
            Text("Create a group")
        } footer: {
            Text("Then you can invite people to it. You can be in up to 5 groups.")
        }
    }

    private var join: some View {
        Section {
            TextField("Invite code or link", text: $code)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
            Button("Join") { Task { if await session.join(code: code) { done() } } }
                .disabled(InviteCode.extract(from: code) == nil || session.isBusy)
        } header: {
            Text("Join with an invite code")
        } footer: {
            Text("Ask someone in the group to tap Invite someone and send you the link or code.")
        }
    }

    /// A code from an invite link fills the field; joining still takes a tap on Join.
    private func takePendingCode() {
        if let pending = session.pendingInviteCode { code = pending }
    }
}

/// Signed in but in no group yet.
struct NoGroupView: View {
    let me: Me

    var body: some View {
        NavigationStack {
            Form {
                AddGroupSections(suggestedName: "Home")
                PlacesSection()
                AccountSection(me: me)
            }
            .navigationTitle("Hi, \(me.user.displayName)")
        }
    }
}

/// Another group, from the main screen or an invite link.
struct AddGroupView: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Form { AddGroupSections(done: { dismiss() }) }
            .navigationTitle("Create or join")
            .onDisappear { session.pendingInviteCode = nil }
    }
}
