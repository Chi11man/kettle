import Foundation

// Shared by the app and the Live Activity. Trips as the Worker describes them are in Core/Trips.swift. All times are
// Unix seconds (Double), never Date, in JSON.

/// People who can share trips with each other, e.g. one home. Created in the app; others join with an invite code or link.
/// (Not called Group: that's SwiftUI's.)
struct PeopleGroup: Codable, Hashable, Sendable, Identifiable {
    let id: String
    var name: String
    /// Whether it's this person's main group. Nobody else sees that.
    var isMain: Bool
    var members: [Member]
    /// Whether this person created it, so can remove people. nil: the Worker is from before that.
    var isCreator: Bool?
}

/// One person in a group. `id` is stable (from Sign in with Apple, via the Worker); `displayName` is what others see.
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
