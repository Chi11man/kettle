import Foundation

// The data model is multi-household from the start (v2 decisions): every trip belongs to a household and a member,
// and nothing is keyed by a hard-coded person. All times are Unix seconds (Double), never Date, in JSON.

/// A group of people who share trips, e.g. one home. Created in the app; others join with an invite code or link.
struct Household: Codable, Hashable, Sendable, Identifiable {
    let id: String
    var name: String
    var members: [Member]

    func member(_ id: Member.ID) -> Member? { members.first { $0.id == id } }

    /// Who should hear about a trip: every other member of the same household. Never the traveller themself,
    /// and never anyone when the trip belongs to another household (households' data is kept apart).
    func recipients(of trip: Trip) -> [Member] {
        guard trip.householdId == id, member(trip.travellerId) != nil else { return [] }
        return members.filter { $0.id != trip.travellerId }
    }
}

/// One person in a household. `id` is stable (from Sign in with Apple, via the Worker); `displayName` is what others see.
struct Member: Codable, Hashable, Sendable, Identifiable {
    let id: String
    var displayName: String
}

enum TravelMode: String, Codable, CaseIterable, Sendable {
    case drive, walk, transit, train
}

enum TripState: String, Codable, Sendable {
    case enRoute, arrived, cancelled
}

enum TrainStatus: String, Codable, Sendable {
    case onTime, late, cancelled, arrived
}

/// The National Rail part of a train trip. The traveller sends the ids; the Worker fills in the live fields.
struct TrainLeg: Codable, Hashable, Sendable {
    var serviceId: String
    var runDate: String
    var fromCrs: String
    var toCrs: String
    var fromName: String
    var toName: String
    var departure: Double
    var lastLegSeconds: Double
    var lastLegMode: TravelMode
    var scheduledArrival: Double?
    var expectedArrival: Double?
    var status: TrainStatus?
}

/// One journey by one member. Holds a display name for the destination only: never an address or coordinates.
struct Trip: Codable, Hashable, Sendable, Identifiable {
    let id: String
    let householdId: Household.ID
    let travellerId: Member.ID
    var destinationName: String
    var mode: TravelMode
    var train: TrainLeg?
    var state: TripState
    var leftAt: Double
    var updatedAt: Double
    var travelSeconds: Double
    var etaEarly: Double?
    var etaLate: Double?

    var window: String? { TripMath.formatWindow(etaEarly: etaEarly, etaLate: etaLate) }

    /// A destination name the Worker will accept: 1–30 characters after trimming.
    static func isValidDestinationName(_ name: String) -> Bool {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return !trimmed.isEmpty && trimmed.count <= Config.maxDestinationNameLength
    }
}
