import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

/// This app's page in the Settings app.
enum AppSettings {
    @MainActor static var url: URL? {
        #if canImport(UIKit)
        URL(string: UIApplication.openSettingsURLString)
        #else
        nil
        #endif
    }
}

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
