#if os(iOS)
import AppIntents

// The buttons on the traveller's own Live Activity. iOS runs these in the app, not in the widgets extension (that's
// what LiveActivityIntent means), launching it in the background if need be. The extension only needs the types.

@MainActor
enum TripIntentHandler {
    /// Set by TripController as the app launches. nil in the extension.
    static var arrived: (@MainActor (Double) async -> Void)?
    static var end: (@MainActor (Double) async -> Void)?
    static var stillGoing: (@MainActor (Double) async -> Void)?
}

struct ArrivedIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "I've arrived"
    static let isDiscoverable = false

    @Parameter(title: "Trip") var trip: Double

    init() {}
    init(trip: Double) { self.trip = trip }

    func perform() async throws -> some IntentResult {
        await TripIntentHandler.arrived?(trip)
        return .result()
    }
}

struct StillGoingIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Yes, still going"
    static let isDiscoverable = false

    @Parameter(title: "Trip") var trip: Double

    init() {}
    init(trip: Double) { self.trip = trip }

    func perform() async throws -> some IntentResult {
        await TripIntentHandler.stillGoing?(trip)
        return .result()
    }
}

struct EndTripIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "End trip"
    static let isDiscoverable = false

    @Parameter(title: "Trip") var trip: Double

    init() {}
    init(trip: Double) { self.trip = trip }

    func perform() async throws -> some IntentResult {
        await TripIntentHandler.end?(trip)
        return .result()
    }
}
#endif
