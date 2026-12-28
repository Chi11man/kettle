import Foundation
import Testing

@Suite("Getting started: which screen comes next")
struct OnboardingTests {
    private func next(_ o: Onboarding, signedIn: Bool = true, inGroup: Bool = true,
                      notifications: NotificationPermission = .notAsked, hasHome: Bool = false) -> Onboarding.Step {
        o.next(signedIn: signedIn, inGroup: inGroup, notifications: notifications, hasHome: hasHome)
    }

    @Test("A new person: intro, sign in, a group, notifications, Home, then the main screen")
    func inOrder() {
        var o = Onboarding()
        #expect(next(o, signedIn: false, inGroup: false) == .intro)
        o.introSeen = true
        #expect(next(o, signedIn: false, inGroup: false) == .signIn)
        #expect(next(o, inGroup: false) == .group)
        #expect(next(o) == .notifications)
        #expect(next(o, notifications: .allowed) == .home)
        #expect(next(o, notifications: .allowed, hasHome: true) == .main)
    }

    @Test("Saying no, or not now, always leads on to the main screen, and isn't asked again")
    func skipping() {
        var o = Onboarding(introSeen: true)
        #expect(next(o, notifications: .refused) == .home)
        o.notificationsSkipped = true
        #expect(next(o, notifications: .notAsked) == .home)
        o.homeSkipped = true
        for permission in [NotificationPermission.unknown, .notAsked, .allowed, .refused] {
            #expect(next(o, notifications: permission) == .main)
        }
    }

    @Test("Updating an app that's already set up shows none of it")
    func existingPerson() {
        #expect(next(Onboarding(), notifications: .allowed, hasHome: true) == .main)
        #expect(next(Onboarding(), notifications: .refused, hasHome: true) == .main)
    }

    @Test("A slow answer about notifications never blocks the way")
    func unknownPermission() {
        #expect(next(Onboarding(), notifications: .unknown, hasHome: true) == .main)
    }

    @Test("Leaving the last group goes back to choosing one, without repeating the rest")
    func leaving() {
        let o = Onboarding(introSeen: true, notificationsSkipped: true, homeSkipped: true)
        #expect(next(o, inGroup: false) == .group)
        #expect(next(o) == .main)
        #expect(next(o, signedIn: false, inGroup: false) == .signIn)
    }

    @Test("Testing: showing it again goes through each screen once, then stops")
    func replay() {
        var seen: [Onboarding.Step] = []
        var step = Onboarding.replayStep(after: nil)
        while let now = step, seen.count < 10 {
            seen.append(now)
            step = Onboarding.replayStep(after: now)
        }
        #expect(seen == [.intro, .notifications, .home])
    }

    @Test func rememberedOnThePhone() throws {
        let name = "onboarding-tests-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let store = OnboardingStore(defaults: defaults)
        #expect(store.load() == Onboarding())
        let some = Onboarding(introSeen: true, homeSkipped: true)
        store.save(some)
        #expect(store.load() == some)
        defaults.set(Data("nonsense".utf8), forKey: OnboardingStore.key)
        #expect(store.load() == Onboarding())
    }
}
