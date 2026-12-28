import Foundation
@preconcurrency import UserNotifications

/// Schedules "Still heading to …?" for the late end of the window (later once extended), and moves it as that moves.
@MainActor
final class StillHeadingAlert {
    private var scheduled: (trip: Double, askAt: Double)?

    func schedule(place: String, trip: Double, askAt: Double?, now: Double) {
        guard let askAt, scheduled?.trip != trip || scheduled?.askAt != askAt else { return }
        guard let delay = StillHeading.delay(until: askAt, now: now) else { return }
        clear() // also takes away one already shown: it's no longer time to ask
        scheduled = (trip, askAt)
        let content = UNMutableNotificationContent()
        content.title = Config.appName
        content.body = StillHeading.question(place: place)
        content.sound = .default
        content.categoryIdentifier = StillHeading.id
        content.userInfo = [StillHeading.tripKey: trip]
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: delay, repeats: false)
        // Without permission this does nothing. It's asked for while getting started, not here.
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: StillHeading.id, content: content, trigger: trigger))
    }

    func clear() {
        scheduled = nil
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [StillHeading.id])
        center.removeDeliveredNotifications(withIdentifiers: [StillHeading.id])
    }
}

/// Taps on that notification: the notification itself ends the trip, as it says; its buttons say what they do.
final class TripNotificationDelegate: NSObject, UNUserNotificationCenterDelegate {
    @MainActor static let shared = TripNotificationDelegate()
    /// Set by TripController as the app launches.
    @MainActor static var onTap: (@MainActor (TripButton, Double) async -> Void)?

    /// Before the app finishes launching, or a tap that launched it is lost.
    func register() {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        let going = UNNotificationAction(identifier: TripButton.stillGoing.rawValue, title: "Yes, still going")
        let arrived = UNNotificationAction(identifier: TripButton.arrived.rawValue, title: "I've arrived")
        let end = UNNotificationAction(identifier: TripButton.end.rawValue, title: "End trip", options: .destructive)
        center.setNotificationCategories([
            UNNotificationCategory(identifier: StillHeading.id, actions: [going, arrived, end], intentIdentifiers: []),
        ])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        let content = response.notification.request.content
        let button = response.actionIdentifier == UNNotificationDefaultActionIdentifier
            ? TripButton.end : TripButton(rawValue: response.actionIdentifier)
        if content.categoryIdentifier == StillHeading.id, let button, let trip = content.userInfo[StillHeading.tripKey] as? Double {
            Task { @MainActor in await Self.onTap?(button, trip) }
        }
        completionHandler()
    }

    /// Also shown while the app is open.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound])
    }
}
