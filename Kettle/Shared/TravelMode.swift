import Foundation

/// How someone is travelling, as the Worker, the pushes and this phone's files name it.
enum TravelMode: Hashable, Sendable {
    case drive, walk, cycle, transit, train
    /// One this build doesn't know, from a newer app: shown as travelling, never as another mode, and saved as it came.
    case other(String)
}

extension TravelMode: RawRepresentable {
    init(rawValue: String) {
        switch rawValue {
        case "drive": self = .drive
        case "walk": self = .walk
        case "cycle": self = .cycle
        case "transit": self = .transit
        case "train": self = .train
        default: self = .other(rawValue)
        }
    }

    var rawValue: String {
        switch self {
        case .drive: "drive"
        case .walk: "walk"
        case .cycle: "cycle"
        case .transit: "transit"
        case .train: "train"
        case .other(let name): name
        }
    }

    var isKnown: Bool { if case .other = self { false } else { true } }
}

extension TravelMode: Codable {
    init(from decoder: any Decoder) throws {
        self.init(rawValue: (try? decoder.singleValueContainer().decode(String.self)) ?? "")
    }

    func encode(to encoder: any Encoder) throws {
        var value = encoder.singleValueContainer()
        try value.encode(rawValue)
    }
}

/// The ones to choose from, in the order they're shown.
extension TravelMode: CaseIterable {
    static let allCases: [TravelMode] = [.drive, .walk, .cycle, .transit, .train]
}

extension TravelMode {
    /// On the pickers.
    var label: String {
        switch self {
        case .drive: "Drive"
        case .walk: "Walk"
        case .cycle: "Cycle"
        case .transit: "Transit"
        case .train: "Train"
        case .other: "Travelling"
        }
    }

    /// The SF Symbol, on trip cards and Live Activities.
    var symbol: String {
        switch self {
        case .drive: "car.fill"
        case .walk: "figure.walk"
        case .cycle: "bicycle"
        case .transit: "bus.fill"
        case .train: "tram.fill"
        case .other: "signpost.right.fill"
        }
    }

    /// What VoiceOver says for the symbol.
    var spoken: String {
        switch self {
        case .drive: "Driving"
        case .walk: "Walking"
        case .cycle: "Cycling"
        case .transit: "By public transport"
        case .train: "By train"
        case .other: "Travelling"
        }
    }
}
