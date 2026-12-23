import Foundation
import Observation

/// What this phone has been shown while getting started (see `Onboarding`), for the screens.
@MainActor @Observable
final class Welcome {
    var shown: Onboarding {
        didSet { if shown != oldValue { store.save(shown) } }
    }

    @ObservationIgnored private let store: OnboardingStore

    init(defaults: UserDefaults = .standard) {
        store = OnboardingStore(defaults: defaults)
        shown = store.load()
    }
}
