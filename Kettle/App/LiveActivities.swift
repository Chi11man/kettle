import Foundation
import Observation
// Its settings object is only read here, never shared; not every SDK marks it Sendable.
@preconcurrency import UserNotifications
#if canImport(UIKit)
import UIKit
#endif
#if canImport(ActivityKit)
// Activity isn't Sendable; everything here stays on the main actor, so its checks are relaxed for this module.
@preconcurrency import ActivityKit
#endif

/// Live Activities for the others' trips. The Worker starts, updates and ends them by push (src/v2/push.ts);
/// this side keeps the Worker supplied with this phone's tokens, and tidies up activities whose trip already
/// finished. When a push-to-start arrives, iOS wakes the app in the background: Session makes this object at
/// launch, so the new activity's token is sent even if no screen is shown.
@MainActor @Observable
final class LiveActivities {
    /// How registration is going, shown on the Account screen.
    private(set) var status = PushStatus()

    @ObservationIgnored private let device = PushDevice.thisPhone()
    @ObservationIgnored private let api: @MainActor () -> KettleAPI?
    /// A Live Activity has just appeared on this phone.
    @ObservationIgnored private let appeared: @MainActor () async -> Void
    @ObservationIgnored private var listening = false
    /// The latest tokens, so they can be sent again after signing in (the token streams only report changes).
    @ObservationIgnored private var startToken: Data?
    @ObservationIgnored private var activityTokens: [String: (token: Data, travellerId: String, leftAt: Double)] = [:]
    /// Activities whose latest token the Worker hasn't accepted yet: tried again whenever the app has a connection.
    @ObservationIgnored private var unsent: Set<String> = []
    @ObservationIgnored private var watched: Set<String> = []
    /// The session the tokens were last sent with: a new sign-in sends them again.
    @ObservationIgnored private var sentWithSession: String?
    /// The start token last sent, or being sent, and the session it went with: iOS and signing in can both offer it at once.
    @ObservationIgnored private var sentStart: (token: Data, session: String?)?

    init(api: @escaping @MainActor () -> KettleAPI?, appeared: @escaping @MainActor () async -> Void) {
        self.api = api
        self.appeared = appeared
        status.remote = RemotePush.result
        RemotePush.onChange = { [weak self] step in self?.status.remote = step }
    }

    /// Starts listening for tokens (once per launch), and sends what's known if this session hasn't had it yet.
    func signedIn() {
        status.signedIn = true
        listen()
        Task { await checkNotifications() }
        guard let api = api() else { return }
        let newSession = api.token != sentWithSession
        sentWithSession = api.token
        if newSession { unsent.formUnion(activityTokens.keys) }
        Task {
            if status.activitiesEnabled == false {
                if newSession { await sendActivitiesOff(with: api) }
            } else if newSession || status.sent != .done, let startToken { await sendStartToken(startToken, with: api) }
            for id in unsent { await sendActivityToken(id) }
        }
    }

    /// A sign-out the Worker hasn't accepted yet: it can still start activities here, which `watch` takes off again.
    func watchForStrays() { listen() }

    /// The session has ended: clears the screen.
    func endAll() async {
        sentWithSession = nil
        sentStart = nil
        status.signedIn = false
        status.sent = .waiting
        #if canImport(ActivityKit)
        for activity in Activity<KettleTripAttributes>.activities {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
        #endif
    }

    /// With fresh trips from the Worker: ends any activity whose trip has finished (a missed end push).
    func endFinished(given trips: [SharedTrip], unreadable: [UnreadableTrip] = []) async {
        #if canImport(ActivityKit)
        // Late trips are .stale (past the push's stale date) but still showing.
        for activity in Activity<KettleTripAttributes>.activities
        where activity.activityState == .active || activity.activityState == .stale {
            guard case .end(let state, let after) = LiveActivityCleanup.decide(activity.attributes, trips: trips, unreadable: unreadable) else { continue }
            let policy: ActivityUIDismissalPolicy = after.map { .after(Date().addingTimeInterval($0)) } ?? .immediate
            await activity.end(ActivityContent(state: state, staleDate: nil), dismissalPolicy: policy)
        }
        #endif
    }

    // MARK: Tokens

    private func listen() {
        #if canImport(ActivityKit)
        guard !listening else { return }
        listening = true
        status.activitiesEnabled = ActivityAuthorizationInfo().areActivitiesEnabled
        Task {
            for await enabled in ActivityAuthorizationInfo().activityEnablementUpdates {
                let changed = status.activitiesEnabled != enabled
                status.activitiesEnabled = enabled
                guard changed, let api = api() else { continue }
                if enabled { if let startToken { await sendStartToken(startToken, with: api) } } else { await sendActivitiesOff(with: api) }
            }
        }
        Task {
            for await token in Activity<KettleTripAttributes>.pushToStartTokenUpdates {
                startToken = token
                status.startTokenReceived = true
                if let api = api() { await sendStartToken(token, with: api) }
            }
        }
        Task {
            for await activity in Activity<KettleTripAttributes>.activityUpdates {
                watch(activity)
            }
        }
        for activity in Activity<KettleTripAttributes>.activities {
            watch(activity)
        }
        #endif
    }

    private func sendStartToken(_ token: Data, with api: KettleAPI) async {
        if let sentStart, sentStart == (token, api.token) { return }
        sentStart = (token, api.token)
        do {
            try await api.registerPushToStart(token, device: device)
            status.sent = .done
        } catch {
            if let sentStart, sentStart == (token, api.token) { self.sentStart = nil }
            status.sent = .failed(error.localizedDescription)
        }
    }

    private func sendActivitiesOff(with api: KettleAPI) async {
        let device = device
        sentStart = nil // sent again if they're turned back on
        await PushRetry.run { try await api.registerActivitiesOff(device: device) }
        status.sent = .waiting
    }

    /// Without this token the Worker can't update or end the activity, so it's worth a few tries. Usually runs in
    /// the background, just after a push-to-start woke the app: the background task asks iOS for time to finish.
    private func sendActivityToken(_ id: String) async {
        #if canImport(UIKit)
        var task = UIBackgroundTaskIdentifier.invalid
        task = UIApplication.shared.beginBackgroundTask(withName: "Live Activity token") {
            UIApplication.shared.endBackgroundTask(task)
            task = .invalid
        }
        defer { if task != .invalid { UIApplication.shared.endBackgroundTask(task) } }
        #endif
        let device = device
        await PushRetry.run {
            // Read again on each try: the token or the session may have changed, or the activity ended.
            guard let entry = self.activityTokens[id], let api = self.api() else { return }
            try await api.registerActivity(entry.token, travellerId: entry.travellerId, leftAt: entry.leftAt, device: device)
            if self.activityTokens[id]?.token == entry.token { self.unsent.remove(id) }
        }
    }

    /// Notification permission, so the "…'s heading home" alert can show and sound. Asked only from a button on a
    /// screen that says why: iOS shows its question once.
    func requestNotifications() async {
        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
        await checkNotifications()
    }

    /// What iOS has now: it may have been changed in Settings.
    private func checkNotifications() async {
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .notDetermined: status.notifications = .notAsked
        case .denied: status.notifications = .refused
        default: status.notifications = .allowed
        }
    }

    #if canImport(ActivityKit)
    private func watch(_ activity: Activity<KettleTripAttributes>) {
        let id = activity.id
        guard api() != nil else { // nobody is signed in, so nobody's trips are shown here
            Task { await activity.end(nil, dismissalPolicy: .immediate) }
            return
        }
        guard !watched.contains(id) else { return }
        let shown = Activity<KettleTripAttributes>.activities.filter {
            watched.contains($0.id) && ($0.activityState == .active || $0.activityState == .stale)
        }
        if shown.contains(where: { LiveActivityCleanup.isDuplicate(activity.attributes, of: $0.attributes) }) {
            Task { await activity.end(nil, dismissalPolicy: .immediate) }
            return
        }
        watched.insert(id)
        let travellerId = activity.attributes.travellerId
        let leftAt = activity.attributes.leftAt
        let attributes = activity.attributes
        Task { await appeared() }
        Task {
            for old in Activity<KettleTripAttributes>.activities where LiveActivityCleanup.isReplaced(old.attributes, by: attributes) {
                await old.end(nil, dismissalPolicy: .immediate)
            }
        }
        Task {
            for await token in activity.pushTokenUpdates {
                guard travellerId != LiveActivityCleanup.testTravellerId else { continue } // no trip, so no updates
                activityTokens[id] = (token, travellerId, leftAt)
                unsent.insert(id)
                await sendActivityToken(id)
            }
            // The activity ended: its token is no use any more.
            activityTokens[id] = nil
            unsent.remove(id)
            watched.remove(id)
        }
    }
    #endif
}
