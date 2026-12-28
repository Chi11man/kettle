import Foundation
#if canImport(UIKit)
import UIKit
#endif

/// Asks iOS for time to finish `work` if the app is in the background (or goes there meanwhile).
@MainActor
func withBackgroundTime(_ name: String, _ work: @MainActor () async -> Void) async {
    #if canImport(UIKit)
    var task = UIBackgroundTaskIdentifier.invalid
    task = UIApplication.shared.beginBackgroundTask(withName: name) {
        UIApplication.shared.endBackgroundTask(task)
        task = .invalid
    }
    defer { if task != .invalid { UIApplication.shared.endBackgroundTask(task) } }
    #endif
    await work()
}
