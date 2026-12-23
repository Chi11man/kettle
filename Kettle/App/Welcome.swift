import Foundation
import Observation

/// What this phone has been shown while getting started (see `Onboarding`), for the screens.
@MainActor @Observable
final class Welcome {
    var shown: Onboarding {
        didSet { if shown != oldValue { store.save(shown) } }
    }

    /// Testing: the screen being shown again. Not kept: closing the app ends it.
    private(set) var replay: Onboarding.Step?

    @ObservationIgnored private let store: OnboardingStore

    init(defaults: UserDefaults = .standard) {
        store = OnboardingStore(defaults: defaults)
        shown = store.load()
    }

    /// The person has finished with this screen, by doing it or by skipping it.
    func finished(_ step: Onboarding.Step) {
        if replay != nil {
            replay = Onboarding.replayStep(after: step)
            return
        }
        switch step {
        case .intro: shown.introSeen = true
        case .notifications: shown.notificationsSkipped = true
        case .home: shown.homeSkipped = true
        case .signIn, .household, .main: break
        }
    }

    /// Testing: goes through the screens again, without signing out or changing what's set up.
    func showAgain() {
        shown.firstTripStarted = false // the tip too
        replay = Onboarding.replayStep(after: nil)
    }
}
