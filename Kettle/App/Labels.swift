import SwiftUI

extension Color {
    /// The deep teal from the v2 look.
    static let kettleTeal = Color(red: 0.06, green: 0.46, blue: 0.43)
}

extension TravelMode {
    var label: String {
        switch self {
        case .drive: "Drive"
        case .walk: "Walk"
        case .transit: "Transit"
        case .train: "Train"
        }
    }
}

extension Invite: Identifiable {
    var id: String { code }
}
