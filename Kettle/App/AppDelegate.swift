import UIKit

/// Registers this phone with APNs at every launch. Without `registerForRemoteNotifications`, iOS may never hand
/// out a Live Activity push-to-start token, and the Worker can't start anything on this phone.
/// The device token itself isn't used: only whether registration worked, for the Account screen.
final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        application.registerForRemoteNotifications()
        TripNotificationDelegate.shared.register()
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        RemotePush.report(.done)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        RemotePush.report(.failed(error.localizedDescription))
    }
}

/// Passes the APNs registration result to LiveActivities, which may be made before or after it arrives.
@MainActor
enum RemotePush {
    private(set) static var result: PushStatus.Step = .waiting
    static var onChange: (@MainActor (PushStatus.Step) -> Void)?

    static func report(_ step: PushStatus.Step) {
        result = step
        onChange?(step)
    }
}
