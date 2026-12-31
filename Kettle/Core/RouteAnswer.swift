import Foundation

/// Apple Maps' answer about a journey. Only ever for the mode asked about: another mode's time is never used in its place.
enum RouteAnswer: Equatable, Sendable {
    case seconds(Double)
    /// It has no route that way. It says the same if asked too often, so it's worth another try.
    case noRoute
    /// It couldn't be asked: offline, say.
    case unavailable

    var seconds: Double? { if case .seconds(let seconds) = self { seconds } else { nil } }

    /// Why a trip can't start. nil: it can.
    func problem(for mode: TravelMode) -> String? {
        switch (self, mode) {
        case (.seconds, _): nil
        case (.noRoute, .cycle): "Apple Maps gave no cycling route for this journey. Choose another way to travel, or try again in a minute."
        case (.unavailable, .cycle): "Couldn't get a cycling route from Apple Maps. Check your connection and try again."
        case (_, .transit): "Apple Maps has no public transport times for this journey. Try another way to travel."
        default: "Apple Maps couldn't work out this journey. Check the destination and your connection."
        }
    }
}
