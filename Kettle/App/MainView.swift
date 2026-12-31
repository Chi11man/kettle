import SwiftUI

/// This person's trip, everyone else's that they can see, their groups, saved places and the account.
struct MainView: View {
    let me: Me
    @Environment(Session.self) private var session
    @Environment(TripController.self) private var trips
    @Environment(Welcome.self) private var welcome
    @Environment(\.openURL) private var openURL
    @State private var addingGroup = false
    @State private var startingTrip = false

    private var othersTrips: [SharedTrip] { session.trips.filter { $0.mine != true } }

    var body: some View {
        NavigationStack {
            List {
                if let joins = session.joins {
                    Section {
                        HStack {
                            Label(joins.message, systemImage: "person.badge.plus")
                            Spacer()
                            Button("Dismiss", systemImage: "xmark") { session.joinsSeen() }
                                .labelStyle(.iconOnly)
                                .buttonStyle(.borderless)
                        }
                    }
                }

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
                    let hidden = session.unreadableTrips.filter { $0.mine != true }.count
                    if hidden > 0 {
                        Text("\(hidden == 1 ? "A trip" : "\(hidden) trips") can't be shown here. Update \(Config.appName) to see \(hidden == 1 ? "it" : "them").")
                            .foregroundStyle(.secondary)
                    } else if othersTrips.isEmpty {
                        Text("No one else is travelling.").foregroundStyle(.secondary)
                    }
                    ForEach(othersTrips) { SharedTripCard(trip: $0) }
                    NotificationsOffRow()
                }

                Section {
                    ForEach(me.groups) { group in
                        NavigationLink { GroupView(id: group.id) } label: {
                            HStack {
                                Text(group.name)
                                Spacer()
                                if group.isMain { Text("Main").foregroundStyle(.secondary) }
                            }
                        }
                    }
                    Button { addingGroup = true } label: {
                        Label("Create or join a group", systemImage: "plus")
                    }
                } header: {
                    Text("Groups")
                } footer: {
                    Text("Open a group to see who's in it or invite someone.")
                }

                PlacesSection()
                NavigationSettingsSection()
                TrainSettingsSection()
                AccountSection(me: me)
            }
            .navigationTitle(Config.appName)
            .navigationDestination(isPresented: $addingGroup) { AddGroupView() }
            // An invite link: the code is filled in there, and joining still takes a tap.
            .onChange(of: session.pendingInviteCode, initial: true) { _, code in if code != nil { addingGroup = true } }
            .refreshable { await session.refresh() }
            .onChange(of: trips.phase, initial: true) { _, phase in
                switch phase { // the tip has done its job
                case .active, .train: welcome.shown.firstTripStarted = true
                case .idle, .starting: break
                }
            }
            .onChange(of: session.tripsLoadedAt) { trips.refreshed() }
            // It may have been about to share a trip with the group that's gone, and the notice can't show over it.
            .onChange(of: session.removal) { _, notice in if notice != nil { startingTrip = false } }
            .sheet(isPresented: $startingTrip) { StartTripView() }
            .sheet(item: navigationOffer) { NavigationOfferView(app: $0) }
            .task {
                // While this screen is open: the groups and the others' trips, every 30 s.
                while !Task.isCancelled {
                    await session.refresh()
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
        }
    }

    private var navigationOffer: Binding<NavigationApp?> {
        Binding(get: { trips.navigationOffer }, set: { trips.navigationOffer = $0 })
    }

    private var tripErrorShown: Binding<Bool> {
        Binding(get: { trips.errorMessage != nil }, set: { if !$0 { trips.errorMessage = nil } })
    }
}
