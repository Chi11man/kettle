import SwiftUI

/// The household: who's in it, inviting someone, saved places and the account.
struct HouseholdView: View {
    let me: Me
    let household: Household
    @Environment(Session.self) private var session
    @State private var invite: Invite?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(household.members) { member in
                        HStack {
                            Text(member.displayName)
                            Spacer()
                            if member.id == me.user.id {
                                Text("You").foregroundStyle(.secondary)
                            }
                        }
                    }
                    Button {
                        Task { invite = await session.createInvite() }
                    } label: {
                        Label("Invite someone", systemImage: "person.badge.plus")
                    }
                    .disabled(session.isBusy)
                } header: {
                    Text("People")
                } footer: {
                    Text("Everyone here sees each other's trips.")
                }

                PlacesSection()
                AccountSection(me: me)
            }
            .navigationTitle(household.name)
            .refreshable { await session.refresh() }
            .sheet(item: $invite) { InviteView(invite: $0) }
            .alert("You're already in \(household.name)", isPresented: pendingInviteShown) {
                Button("OK", role: .cancel) {}
            } message: {
                Text("To join another household, leave this one first, then open the invite link again.")
            }
        }
    }

    private var pendingInviteShown: Binding<Bool> {
        Binding(get: { session.pendingInviteCode != nil }, set: { if !$0 { session.pendingInviteCode = nil } })
    }
}
