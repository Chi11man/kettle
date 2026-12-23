import Foundation

/// Notification permission, as iOS has it.
enum NotificationPermission: Equatable, Sendable {
    /// iOS hasn't told us yet.
    case unknown
    case notAsked, allowed, refused
}

/// What this phone has been shown while getting started. Every step can be skipped, and is offered once.
struct Onboarding: Codable, Equatable, Sendable {
    var introSeen = false
    var notificationsSkipped = false
    var homeSkipped = false
    var firstTripStarted = false

    enum Step: Equatable, Sendable {
        case intro, signIn, household, notifications, home, main
    }

    /// The screen to show now. It depends on how things are, not on which screen came before, so closing the app
    /// half-way, an invite link or an answer given in Settings can't leave anyone stuck. Someone updating the
    /// app, already signed in and set up, goes straight to the main screen.
    func next(signedIn: Bool, inHousehold: Bool, notifications: NotificationPermission, hasHome: Bool) -> Step {
        guard signedIn else { return introSeen ? .signIn : .intro }
        guard inHousehold else { return .household }
        if notifications == .notAsked, !notificationsSkipped { return .notifications }
        if !hasHome, !homeSkipped { return .home }
        return .main
    }

    /// Testing: the steps shown again to someone already signed in and in a household, whatever is set up. nil: done.
    static func replayStep(after step: Step?) -> Step? {
        switch step {
        case nil: .intro
        case .intro: .notifications
        case .notifications: .home
        case .home, .signIn, .household, .main: nil
        }
    }
}

/// Kept in this app's settings on the phone.
struct OnboardingStore {
    static let key = "onboarding"
    let defaults: UserDefaults

    func load() -> Onboarding {
        guard let data = defaults.data(forKey: Self.key) else { return Onboarding() }
        return (try? JSONDecoder().decode(Onboarding.self, from: data)) ?? Onboarding()
    }

    func save(_ onboarding: Onboarding) {
        defaults.set(try? JSONEncoder().encode(onboarding), forKey: Self.key)
    }
}
