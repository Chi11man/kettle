import SwiftUI

/// One group: who's in it, inviting someone, its name, making it the main one, and leaving.
struct GroupView: View {
    let id: String
    @Environment(Session.self) private var session
    @Environment(TripController.self) private var trips
    @Environment(\.dismiss) private var dismiss
    @State private var invite: Invite?
    @State private var renaming = false
    @State private var newName = ""
    @State private var confirmLeave = false

    var body: some View {
        if case .signedIn(let me) = session.phase, let group = me.groups.first(where: { $0.id == id }) {
            content(group, me: me)
        } else {
            ContentUnavailableView("You're not in this group", systemImage: "person.2.slash")
        }
    }

    private func content(_ group: PeopleGroup, me: Me) -> some View {
        List {
            Section {
                ForEach(group.members) { member in
                    HStack {
                        Text(member.displayName)
                        Spacer()
                        if member.id == me.user.id { Text("You").foregroundStyle(.secondary) }
                    }
                }
                Button {
                    Task { invite = await session.createInvite(to: group.id) }
                } label: {
                    Label("Invite someone", systemImage: "person.badge.plus")
                }
            } header: {
                Text("People")
            } footer: {
                Text("Everyone here sees the trips that are shared with \(group.name).")
            }

            Section {
                if group.isMain {
                    Label("Your main group", systemImage: "star.fill").foregroundStyle(.secondary)
                } else {
                    Button("Make this my main group") { Task { await session.setMain(group.id) } }
                }
            } footer: {
                Text("A new trip is shared with your main group unless you choose otherwise. Only you see which one that is.")
            }

            Section {
                Button("Change the group's name") {
                    newName = group.name
                    renaming = true
                }
                Button("Leave \(group.name)", role: .destructive) { confirmLeave = true }
            }
        }
        .disabled(session.isBusy)
        .navigationTitle(group.name)
        .refreshable { await session.refresh() }
        .sheet(item: $invite) { InviteView(invite: $0, groupName: group.name) }
        .alert("Group name", isPresented: $renaming) {
            TextField("Name", text: $newName)
            Button("Save") { Task { await session.renameGroup(group.id, to: newName) } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Everyone in the group sees the new name.")
        }
        .confirmationDialog("Leave \(group.name)?", isPresented: $confirmLeave, titleVisibility: .visible) {
            let leaving = LeavingGroup(group, me: me, tripGroupIds: trips.sharedWith)
            if leaving.mainChoices.isEmpty {
                Button("Leave", role: .destructive) { leave(group) }
            } else {
                ForEach(leaving.mainChoices) { other in
                    Button("Leave, and make \(other.name) my main group", role: .destructive) { leave(group, newMain: other.id) }
                }
            }
        } message: {
            Text(LeavingGroup(group, me: me, tripGroupIds: trips.sharedWith).message)
        }
    }

    private func leave(_ group: PeopleGroup, newMain: String? = nil) {
        Task {
            guard await session.leaveGroup(group.id, newMain: newMain) else { return }
            trips.left(group: group.id)
            dismiss()
        }
    }
}
