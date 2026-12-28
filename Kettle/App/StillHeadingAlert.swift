import Foundation
@preconcurrency import UserNotifications

/// Schedules "Still heading to …?" for the late end of the window (later once extended), and moves it as that moves.
@MainActor
final class StillHeadingAlert {
    private var scheduled: (trip: Double, askAt: Double, canExtend: Bool)?

    func schedule(place: String, trip: Double, end: TripEnd, now: Double) {
        guard let askAt = end.askAt else { return }
        if let scheduled, scheduled == (trip, askAt, end.canExtend) { return }
        guard let delay = StillHeading.delay(until: askAt, now: now) else { return }
        clear() // also takes away one already shown: it's no longer time to ask
        scheduled = (trip, askAt, end.canExtend)
        let content = UNMutableNotificationContent()
        content.title = Config.appName
        content.body = StillHeading.question(place: place)
        content.sound = .default
        content.categoryIdentifier = StillHeading.category(canExtend: end.canExtend)
        content.userInfo = [StillHeading.tripKey: trip]
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: delay, repeats: false)
        // Without permission this does nothing. It's asked for while getting started, not here.
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: StillHeading.id, content: content, trigger: trigger))
    }

    /// "Yes, still going" was tapped too late. A notification, because the button doesn't open the app.
    func sayLimitReached() {
        let content = UNMutableNotificationContent()
        content.title = Config.appName
        content.body = StillHeading.limitReached
        content.sound = .default
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "trip-limit", content: content, trigger: nil))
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
        let categories = [StillHeading.id, StillHeading.atLimitID].map { id in
            UNNotificationCategory(identifier: id, actions: (StillHeading.buttons(category: id) ?? []).map(Self.action), intentIdentifiers: [])
        }
        center.setNotificationCategories(Set(categories))
    }

    private static func action(_ button: TripButton) -> UNNotificationAction {
        switch button {
        case .stillGoing: UNNotificationAction(identifier: button.rawValue, title: "Yes, still going")
        case .arrived: UNNotificationAction(identifier: button.rawValue, title: "I've arrived")
        case .end: UNNotificationAction(identifier: button.rawValue, title: "End trip", options: .destructive)
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        let content = response.notification.request.content
        let button = response.actionIdentifier == UNNotificationDefaultActionIdentifier
            ? TripButton.end : TripButton(rawValue: response.actionIdentifier)
        if StillHeading.buttons(category: content.categoryIdentifier) != nil, let button, let trip = content.userInfo[StillHeading.tripKey] as? Double {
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
