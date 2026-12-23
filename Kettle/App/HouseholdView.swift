import SwiftUI

/// The household: who's in it, inviting someone, saved places and the account.
struct HouseholdView: View {
    let me: Me
    let household: Household
    @Environment(Session.self) private var session
    @Environment(TripController.self) private var trips
    @Environment(Welcome.self) private var welcome
    @Environment(\.openURL) private var openURL
    @State private var invite: Invite?
    @State private var startingTrip = false

    private var othersTrips: [SharedTrip] { session.trips.filter { $0.mine != true } }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    switch trips.phase {
                    case .active(let trip):
                        MyTripCard(trip: trip)
                    case .train(let trip):
                        MyTrainCard(trip: trip)
                    case .starting:
                        HStack {
                            ProgressView()
                            Text("Working out when you'll arrive…").foregroundStyle(.secondary)
                        }
                    case .idle:
                        Button {
                            startingTrip = true
                        } label: {
                            Label("Go somewhere", systemImage: "location.fill")
                                .font(.headline)
                        }
                        if !welcome.shown.firstTripStarted {
                            Text("When you set off, tap Go somewhere, pick a place, then Go.")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                        if let finish = trips.lastFinish {
                            Text(finish).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                } header: {
                    Text("Your trip")
                }

                Section("On the way") {
                    if othersTrips.isEmpty {
                        Text("No one else is travelling.").foregroundStyle(.secondary)
                    }
                    ForEach(othersTrips) { SharedTripCard(trip: $0) }
                    NotificationsOffRow()
                }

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
                NavigationSettingsSection()
                TrainSettingsSection()
                AccountSection(me: me)
            }
            .navigationTitle(household.name)
            .refreshable { await session.refresh() }
            .onChange(of: trips.phase, initial: true) { _, phase in
                switch phase { // the tip has done its job
                case .active, .train: welcome.shown.firstTripStarted = true
                case .idle, .starting: break
                }
            }
            .onChange(of: session.tripsLoadedAt) { trips.syncTrain() }
            .sheet(item: $invite) { InviteView(invite: $0) }
            .sheet(isPresented: $startingTrip) { StartTripView() }
            .sheet(item: navigationOffer) { NavigationOfferView(app: $0) }
            .task {
                // While this screen is open: the others' trips every 30 s (the Live Activity comes later).
                while !Task.isCancelled {
                    await session.refreshTrips()
                    try? await Task.sleep(for: .seconds(30))
                }
            }
            .alert("Trip", isPresented: tripErrorShown) {
                if trips.needsLocationSetting, let settings = AppSettings.url {
                    Button("Open Settings") { openURL(settings) }
                }
                Button("OK", role: .cancel) {}
            } message: {
                Text(trips.errorMessage ?? "")
            }
            .alert("You're already in \(household.name)", isPresented: pendingInviteShown) {
                Button("OK", role: .cancel) {}
            } message: {
                Text("To join another household, leave this one first, then open the invite link again.")
            }
        }
    }

    private var navigationOffer: Binding<NavigationApp?> {
        Binding(get: { trips.navigationOffer }, set: { trips.navigationOffer = $0 })
    }

    private var tripErrorShown: Binding<Bool> {
        Binding(get: { trips.errorMessage != nil }, set: { if !$0 { trips.errorMessage = nil } })
    }

    private var pendingInviteShown: Binding<Bool> {
        Binding(get: { session.pendingInviteCode != nil }, set: { if !$0 { session.pendingInviteCode = nil } })
    }
}
