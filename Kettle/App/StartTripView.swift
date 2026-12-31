import SwiftUI

/// How (Drive, Walk, Cycle, Transit, Train), then where to: a saved place or an address, or for a train, which one.
struct StartTripView: View {
    @Environment(TripController.self) private var trips
    @Environment(\.dismiss) private var dismiss
    @Environment(Places.self) private var places
    @Environment(Session.self) private var session
    @State private var destination: Destination?
    /// What was searched for or pasted, and what the others will be told instead of its name.
    @State private var searched: PlaceResult?
    @State private var sharedName = ""
    /// The saved place `destination` came from. nil: it was searched for.
    @State private var chosenPlace: SavedPlace.ID?
    /// `searched`, being saved.
    @State private var saving: SavedPlace?
    @State private var modeChoice = ModeChoice()
    private var mode: TravelMode { modeChoice.mode }
    /// Go was tapped for a ride, and Apple Maps is being asked for a route.
    @State private var checking: Task<Void, Never>?
    @State private var routeProblem: String?

    // Train
    @State private var from: Station?
    @State private var train: TrainDeparture?
    @State private var to: Station?
    @State private var finalLegOn = false
    @State private var finalLegPlace: SavedPlace?
    @State private var finalLegMode: TravelMode = .walk
    @AppStorage(FinalLeg.minutesKey) private var finalLegMinutes = FinalLeg.defaultMinutes

    // Sharing
    @State private var sharing = SharingSelection()
    /// nil: the file can't be read. Then nothing is assumed, so a group has to be chosen.
    @State private var choices: SharingChoices?

    private var me: Me? { if case .signedIn(let me) = session.phase { me } else { nil } }

    /// The saved place this trip ends at, if it does.
    private var savedPlace: SavedPlace.ID? {
        mode == .train ? (finalLegOn ? finalLegPlace?.id : nil) : chosenPlace
    }

    /// Going somewhere that isn't a saved place, so the traveller says what the others are told.
    private var isSearched: Bool { mode != .train && destination != nil && chosenPlace == nil }

    private var groupId: String? {
        guard let me, let choices = choices ?? (sharing.picked == nil ? nil : SharingChoices()) else { return nil }
        return sharing.groupId(for: savedPlace, choices: choices, me: me)
    }

    private var sharingText: String {
        guard let me, let groupId, let group = me.groups([groupId]).first else { return "Choose a group" }
        return "Sharing with: \(group.name)"
    }

    private var placesOnMap: [SavedPlace] { places.list.places.filter(\.isOnMap) }

    var body: some View {
        NavigationStack {
            Form {
                Section("How?") {
                    Picker("Mode", selection: Binding(get: { mode }, set: { modeChoice.choose($0) })) {
                        ForEach(TravelMode.allCases, id: \.self) { mode in
                            Text(mode.label).tag(mode)
                        }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                }

                if mode == .train {
                    TrainSections(from: $from, train: $train, to: $to, finalLegOn: $finalLegOn,
                                  finalLegPlace: $finalLegPlace, finalLegMode: $finalLegMode, places: placesOnMap)
                } else {
                Section("Where to?") {
                    ForEach(placesOnMap) { place in
                        Button {
                            choose(place)
                        } label: {
                            HStack {
                                PlaceIcon(place: place)
                                Text(place.name).foregroundStyle(Color.primary)
                                Spacer()
                                if chosenPlace == place.id { Image(systemName: "checkmark") }
                            }
                        }
                    }
                    NavigationLink {
                        AddressSearchView(title: "Where to?", onPick: choose)
                    } label: {
                        if isSearched, let searched {
                            HStack {
                                Label(searched.title, systemImage: "mappin")
                                Spacer()
                                Image(systemName: "checkmark")
                            }
                        } else {
                            Label("Search for an address", systemImage: "magnifyingglass")
                        }
                    }
                    PasteLinkRow(onPick: choose)
                    if isSearched, let searched {
                        Button { saving = searched.toSave(mode: mode) } label: {
                            Label("Save this place", systemImage: "plus")
                        }
                    }
                }
                }

                Section {
                    if isSearched {
                        LabeledContent("They'll see:") {
                            TextField(SharedName.fallback, text: $sharedName)
                                .multilineTextAlignment(.trailing)
                                .autocorrectionDisabled()
                        }
                    }
                    NavigationLink {
                        if let me { SharingView(me: me, current: { groupId }, selection: $sharing) }
                    } label: {
                        Label(sharingText, systemImage: "person.2")
                            .foregroundStyle(groupId == nil ? Color.kettleAmber : Color.primary)
                    }
                    Button {
                        guard let group = groupId else { return } // exactly what's shown beside Go
                        if mode == .train {
                            guard let choice = trainChoice else { return }
                            rememberSharing()
                            dismiss()
                            Task { await trips.start(train: choice, sharingWith: [group]) }
                            return
                        }
                        guard var destination else { return }
                        if isSearched { destination.name = SharedName.toSend(sharedName) } // only that text is sent
                        let going = destination
                        let chosenMode = mode
                        guard chosenMode == .cycle else { return start(going, by: chosenMode, sharingWith: group) }
                        routeProblem = nil
                        checking = Task {
                            let problem = await trips.problem(goingTo: going, by: chosenMode)
                            guard !Task.isCancelled else { return } // closed meanwhile
                            checking = nil
                            if let problem { routeProblem = problem } else { start(going, by: chosenMode, sharingWith: group) }
                        }
                    } label: {
                        if checking != nil {
                            HStack { ProgressView(); Text("Looking for a cycling route…") }.frame(maxWidth: .infinity)
                        } else {
                            Text("Go").frame(maxWidth: .infinity).font(.headline)
                        }
                    }
                    .disabled(groupId == nil || (mode == .train ? trainChoice == nil : destination == nil))
                    if let routeProblem {
                        Text(routeProblem).font(.footnote).foregroundStyle(Color.kettleAmber)
                    }
                } footer: {
                    Text(mode == .train
                        ? "The people you share with see where you're going, when you'll arrive and how the train is running."
                        : "Your location is used on this phone only, while the trip is under way. The people you share with see where you're going and when you'll arrive.")
                }
            }
            .disabled(checking != nil)
            .onChange(of: mode) { routeProblem = nil }
            .onChange(of: destination) { routeProblem = nil }
            .navigationTitle("New trip")
            .sheet(item: $saving) { place in
                PlaceEditView(place: place, isNew: true) { // then the trip is to the saved place, by its own name
                    if let saved = places.list.places.first(where: { $0.id == place.id }) { choose(saved) }
                }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
            .onAppear {
                places.load()
                if choices == nil { choices = SharingChoiceStore.onThisPhone.load() }
                if finalLegPlace == nil { finalLegPlace = placesOnMap.first } // Home, once it's set up
            }
        }
        .onDisappear { checking?.cancel() } // Cancel, or swiped away: no trip starts afterwards
    }

    private func start(_ destination: Destination, by mode: TravelMode, sharingWith group: String) {
        rememberSharing()
        dismiss()
        Task { await trips.start(to: destination, mode: mode, sharingWith: [group]) }
    }

    /// Only a choice made by hand: a place whose group was never changed goes on following the main group.
    private func rememberSharing() {
        guard sharing.picked != nil, let groupId, let place = savedPlace else { return }
        var all = choices ?? SharingChoices()
        all.remember(groupId, for: place)
        SharingChoiceStore.onThisPhone.save(all)
    }

    /// Searched for, or from a pasted link.
    private func choose(_ result: PlaceResult) {
        searched = result
        sharedName = SharedName.suggestion(for: result.parts)
        destination = Destination(name: sharedName, coordinate: result.coordinate)
        chosenPlace = nil
    }

    private func choose(_ place: SavedPlace) {
        guard let chosen = place.destination else { return }
        destination = chosen
        chosenPlace = place.id
        modeChoice.suggest(place.mode)
        if mode == .train { // its usual way is by train: pick one, then on to the place
            finalLegPlace = place
            finalLegMode = place.lastLeg == .drive ? .drive : .walk
            finalLegOn = true
        }
    }

    /// Complete once a train and a stop are picked (and, with a final leg, a place).
    private var trainChoice: TrainChoice? {
        guard let from, let train, let to else { return nil }
        var leg: FinalLeg?
        if finalLegOn {
            guard let end = finalLegPlace?.destination else { return nil }
            leg = FinalLeg(place: end, mode: finalLegMode, minutes: finalLegMinutes)
        }
        return TrainChoice(serviceId: train.serviceId, runDate: train.runDate, from: from, to: to, finalLeg: leg)
    }
}
