import Foundation
@preconcurrency import UserNotifications

/// Schedules "Still heading to …?" for the late end of the window, and moves it as the window moves.
@MainActor
final class StillHeadingAlert {
    private var scheduled: (trip: Double, etaLate: Double)?

    func schedule(place: String, trip: Double, etaLate: Double?, now: Double) {
        guard let etaLate, scheduled?.trip != trip || scheduled?.etaLate != etaLate else { return }
        guard let delay = StillHeading.delay(etaLate: etaLate, now: now) else { return }
        clear() // also takes away one already shown: the window has moved since
        scheduled = (trip, etaLate)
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
        let arrived = UNNotificationAction(identifier: TripButton.arrived.rawValue, title: "I've arrived")
        let end = UNNotificationAction(identifier: TripButton.end.rawValue, title: "End trip", options: .destructive)
        center.setNotificationCategories([
            UNNotificationCategory(identifier: StillHeading.id, actions: [arrived, end], intentIdentifiers: []),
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
