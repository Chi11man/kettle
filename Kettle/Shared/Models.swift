import Foundation

// Shared by the app and the Live Activity. Trips as the Worker describes them are in Core/Trips.swift. All times are
// Unix seconds (Double), never Date, in JSON.

/// A group of people who share trips, e.g. one home. Created in the app; others join with an invite code or link.
struct Household: Codable, Hashable, Sendable, Identifiable {
    let id: String
    var name: String
    var members: [Member]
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
