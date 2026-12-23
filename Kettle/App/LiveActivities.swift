import Foundation
import Observation
import UserNotifications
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
    @ObservationIgnored private var listening = false
    @ObservationIgnored private var askedForNotifications = false
    /// The latest tokens, so they can be sent again after signing in (the token streams only report changes).
    @ObservationIgnored private var startToken: Data?
    @ObservationIgnored private var activityTokens: [String: (token: Data, travellerId: String, leftAt: Double)] = [:]
    @ObservationIgnored private var watched: Set<String> = []
    /// The session the tokens were last sent with: a new sign-in sends them again.
    @ObservationIgnored private var sentWithSession: String?

    init(api: @escaping @MainActor () -> KettleAPI?) {
        self.api = api
        status.remote = RemotePush.result
        RemotePush.onChange = { [weak self] step in self?.status.remote = step }
    }

    /// Starts listening for tokens (once per launch), and sends what's known if this session hasn't had it yet.
    func signedIn() {
        status.signedIn = true
        listen()
        askForNotifications()
        guard let api = api(), api.token != sentWithSession else { return }
        sentWithSession = api.token
        Task {
            if let startToken { await sendStartToken(startToken, with: api) }
            for entry in activityTokens.values {
                try? await api.registerActivity(entry.token, travellerId: entry.travellerId, leftAt: entry.leftAt, device: device)
            }
        }
    }

    /// Signing out: the Worker forgets this phone (while the session still works), and its activities go.
    func signOut(using api: KettleAPI?) async {
        try? await api?.unregisterPush(device: device)
        await endAll()
    }

    /// The session ended without a sign-out (deleted, or refused): just clear the screen.
    func endAll() async {
        sentWithSession = nil
        status.signedIn = false
        status.sent = .waiting
        #if canImport(ActivityKit)
        for activity in Activity<KettleTripAttributes>.activities {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
        #endif
    }

    /// With fresh trips from the Worker: ends any activity whose trip has finished (a missed end push).
    func endFinished(given trips: [SharedTrip]) async {
        #if canImport(ActivityKit)
        // Late trips are .stale (past the push's stale date) but still showing.
        for activity in Activity<KettleTripAttributes>.activities
        where activity.activityState == .active || activity.activityState == .stale {
            guard case .end(let state, let after) = LiveActivityCleanup.decide(activity.attributes, trips: trips) else { continue }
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
                status.activitiesEnabled = enabled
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
        do {
            try await api.registerPushToStart(token, device: device)
            status.sent = .done
        } catch {
            status.sent = .failed(error.localizedDescription)
        }
    }

    /// Notification permission, asked once after sign-in, so the "…'s heading home" alert can sound.
    private func askForNotifications() {
        guard !askedForNotifications else { return }
        askedForNotifications = true
        Task {
            let allowed = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])) ?? false
            status.notificationsAllowed = allowed
        }
    }

    #if canImport(ActivityKit)
    private func watch(_ activity: Activity<KettleTripAttributes>) {
        let id = activity.id
        guard watched.insert(id).inserted else { return }
        let travellerId = activity.attributes.travellerId
        let leftAt = activity.attributes.leftAt
        Task {
            for await token in activity.pushTokenUpdates {
                activityTokens[id] = (token, travellerId, leftAt)
                try? await api()?.registerActivity(token, travellerId: travellerId, leftAt: leftAt, device: device)
            }
            // The activity ended: its token is no use any more.
            activityTokens[id] = nil
            watched.remove(id)
        }
    }
    #endif
}
