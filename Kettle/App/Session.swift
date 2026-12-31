import Foundation
import Observation

/// Who's signed in on this phone, and their groups: the one source of truth for the screens.
@MainActor @Observable
final class Session {
    enum Phase: Equatable {
        case loading
        case signedOut
        /// A new account and Apple gave no name: ask for one, then finish the same sign-in.
        case needsName
        case signedIn(Me)
        /// Couldn't load the account (offline, or the server is down). The session token is kept.
        case unavailable(String)
    }

    private(set) var phase: Phase = .loading
    /// Shown as an alert. Set when an action fails.
    var errorMessage: String?
    /// Shown as an alert, once, after an account has been deleted.
    var accountDeleted: AccountDeleted?
    /// A request is in flight: buttons disable themselves.
    private(set) var isBusy = false
    /// An invite code from a link. Never joined automatically: the person sees it and taps Join.
    var pendingInviteCode: String?
    /// The trips shared with this person (`GET /v2/trips`), and their own (`mine`).
    private(set) var trips: [SharedTrip] = []
    /// Those in the same list that this build can't read.
    private(set) var unreadableTrips: [UnreadableTrip] = []
    /// Someone has taken this person out of a group, and they haven't been told yet.
    private(set) var removal: RemovalNotice?
    /// People who have joined this person's groups, until dismissed.
    private(set) var joins: JoinNotice?
    /// When `trips` last came from the Worker (Unix seconds). nil: not yet, so an empty list means nothing.
    private(set) var tripsLoadedAt: Double?

    /// The Worker's address, from this build's Info.plist. nil: the app can't do anything.
    let server: URL?
    @ObservationIgnored private var api: KettleAPI?
    @ObservationIgnored private let knownGroups = KnownGroupsStore.onThisPhone
    /// Goes up around every change made here: an answer asked for before one is out of date.
    @ObservationIgnored private var changes = 0
    /// Sign-outs the Worker hasn't accepted yet. Until it has, it may still send this phone what they could see.
    private(set) var signOuts: [PendingSignOut] = SessionKeychain.readSignOuts()
    @ObservationIgnored private var signingOut: Task<Void, Never>?
    /// The try under way, if one is.
    @ObservationIgnored private var signOutTry: Task<Void, Never>?
    @ObservationIgnored private var pendingSignIn: (identityToken: String, nonce: String)?
    /// The others' trips as Live Activities: this phone's push tokens, and tidying up.
    @ObservationIgnored private(set) var liveActivities: LiveActivities!

    init(server: URL? = ServerConfig.baseURL) {
        self.server = server
        if let server { api = KettleAPI(server: server, token: SessionKeychain.read()) }
        liveActivities = LiveActivities(api: { [weak self] in self?.tripAPI() },
                                        appeared: { [weak self] in await self?.checkNewActivity() })
        // Straight away, not when a screen appears: a push-to-start wakes the app in the background, and the new
        // activity's token must reach the Worker for its updates.
        if api?.token != nil { liveActivities.signedIn() }
        finishSignOuts()
    }

    // MARK: Account

    /// On launch and whenever the app comes back: who am I, and who's in my groups?
    func refresh() async {
        guard let api else { return }
        finishSignOuts()
        guard api.token != nil else {
            if phase == .loading { phase = .signedOut }
            return
        }
        do {
            let asked = changes
            let me = try await api.me()
            guard asked == changes, !isBusy else { return }
            show(me)
            liveActivities.signedIn()
            await refreshTrips()
        } catch APIError.unauthorised {
            forgetSession()
        } catch {
            // Keep showing what we have; only an empty screen becomes an error screen.
            if case .signedIn = phase { return }
            phase = .unavailable(error.localizedDescription)
        }
    }

    /// After Sign in with Apple: the identity token, the raw nonce, and the first name Apple gave (first time only).
    func signIn(identityToken: String, nonce: String, appleGivenName: String?) async {
        pendingSignIn = (identityToken, nonce)
        await finishSignIn(displayName: appleGivenName.flatMap(DisplayName.clean))
    }

    /// Sends the pending sign-in, now perhaps with a name (from the name screen).
    func finishSignIn(displayName: String?) async {
        guard let pending = pendingSignIn else { return }
        await signOutTry?.value // or it could take this phone off again just after it's put back on
        await perform {
            do {
                let result = try await self.client().signInWithApple(
                    identityToken: pending.identityToken, nonce: pending.nonce, displayName: displayName)
                try SessionKeychain.save(result.token)
                self.api?.token = result.token
                self.pendingSignIn = nil
                self.show(result.me)
                await self.signOutTry?.value // one that began meanwhile
                self.liveActivities.signedIn()
            } catch APIError.nameNeeded {
                self.phase = .needsName
            }
        }
    }

    func cancelSignIn() {
        pendingSignIn = nil
        phase = .signedOut
    }

    func rename(to name: String) async {
        guard let name = DisplayName.clean(name) else { return }
        await perform { self.show(try await self.client().rename(to: name)) }
    }

    /// Signs this phone out at once, and tells the Worker: to end the trip that was under way (`finish`), forget this phone
    /// and end the session. If it can't be reached, that's kept and tried again until it accepts it.
    func signOut(ending finish: SavedFinish?) async {
        if let token = api?.token {
            signOuts.append(PendingSignOut(token: token, userId: userId ?? "", deviceId: PushDevice.thisPhone().id, finish: finish))
            keepSignOuts()
        }
        forgetSession()
        finishSignOuts()
        await signOutTry?.value
    }

    /// Tries now, then every 30 seconds while the app is running. Also on launch, and whenever the app comes back.
    private func finishSignOuts() {
        guard !signOuts.isEmpty, server != nil else { return }
        liveActivities.watchForStrays()
        signingOut?.cancel()
        signingOut = Task { [weak self] in
            while !Task.isCancelled, let self, !self.signOuts.isEmpty {
                await self.trySignOuts()
                try? await Task.sleep(for: .seconds(30))
            }
        }
        // Started here too, so that whoever asked can wait for the first try.
        startTry()
    }

    private func trySignOuts() async {
        startTry()
        await signOutTry?.value
    }

    private func startTry() {
        guard signOutTry == nil, let api else { return }
        signOutTry = Task {
            defer { signOutTry = nil }
            await withBackgroundTime("Sign out") {
                for pending in self.signOuts {
                    let left = await pending.send(with: api, signedInAgain: self.userId == pending.userId)
                    guard let i = self.signOuts.firstIndex(where: { $0.token == pending.token }) else { continue }
                    if let left { self.signOuts[i] = left } else { self.signOuts.remove(at: i) }
                    self.keepSignOuts()
                }
            }
        }
    }

    /// If the Keychain refuses, it's still tried for as long as the app runs.
    private func keepSignOuts() { try? SessionKeychain.save(signOuts) }

    private var userId: String? {
        if case .signedIn(let me) = phase { return me.user.id }
        return nil
    }

    /// A Live Activity has just been started on this phone. With a sign-out still to be accepted it may be for whoever
    /// signed out, so it's checked at once against the trips this person can see.
    private func checkNewActivity() async {
        guard !signOuts.isEmpty else { return }
        // iOS may have just launched the app for this, with nothing loaded yet.
        if case .signedIn = phase { await refreshTrips() } else { await refresh() }
    }

    /// Deletes the account on the Worker (leaving every group), then signs out. False: it's still there.
    func deleteAccount(appleCode: String?) async -> Bool {
        await perform {
            let deleted = try await self.client().deleteAccount(appleCode: appleCode)
            self.forgetSession()
            self.accountDeleted = deleted
        }
    }

    // MARK: Groups. Each returns whether it worked; if not, `errorMessage` says why.

    func createGroup(name: String) async -> Bool {
        guard let name = DisplayName.clean(name) else { return false }
        return await perform { self.show(try await self.client().createGroup(name: name)) }
    }

    func renameGroup(_ id: String, to name: String) async {
        guard let name = DisplayName.clean(name) else { return }
        await perform { self.show(try await self.client().renameGroup(id, to: name)) }
    }

    func setMain(_ id: String) async {
        await perform { self.show(try await self.client().setMain(id)) }
    }

    func createInvite(to id: String) async -> Invite? {
        var invite: Invite?
        await perform { invite = try await self.client().createInvite(to: id) }
        return invite
    }

    /// nil: they couldn't be loaded.
    func invites(to id: String) async -> [OpenInvite]? { try? await tripAPI()?.invites(to: id) }

    func cancelInvite(_ code: String, to id: String) async {
        await perform { try await self.client().cancelInvite(code, to: id) }
    }

    func join(code: String) async -> Bool {
        guard let code = InviteCode.extract(from: code) else {
            errorMessage = "That doesn't look like an invite code. It's 8 letters and numbers, like K7PQ-M2XD."
            return false
        }
        return await perform {
            self.show(try await self.client().join(code: code))
            self.pendingInviteCode = nil
        }
    }

    func leaveGroup(_ id: String, newMain: String?) async -> Bool {
        let left = await perform { self.show(try await self.client().leaveGroup(id, newMain: newMain), leaving: id) }
        if left { await refreshTrips() }
        return left
    }

    func removeMember(_ personId: String, from id: String) async {
        if await perform({ self.show(try await self.client().removeMember(personId, from: id)) }) { await refreshTrips() }
    }

    /// The person has read the notice, and picked a new main group if it asked. If that fails, it's shown again later.
    func removalSeen(newMain: String? = nil) async {
        guard let notice = removal else { return }
        removal = nil
        guard let newMain else { return knownGroups.seen(notice) }
        await perform {
            let me = try await self.client().setMain(newMain)
            self.knownGroups.seen(notice)
            self.show(me)
        }
    }

    func joinsSeen() {
        if let joins { knownGroups.seen(joins) }
        joins = nil
    }

    /// `leaving`: a group they've just left themselves.
    private func show(_ me: Me, leaving: String? = nil) {
        let notices = knownGroups.check(me, leaving: leaving)
        if removal != notices.removal { removal = notices.removal }
        if joins != notices.joins { joins = notices.joins }
        if phase != .signedIn(me) { phase = .signedIn(me) }
    }

    /// An invite link opened the app.
    func open(_ url: URL) {
        if let code = InviteCode.fromURL(url) { pendingInviteCode = code }
    }

    // MARK: Trips

    /// Reloads the trips. Quiet on failure: the cards keep what they last showed.
    func refreshTrips() async {
        guard let api = tripAPI(), case .signedIn(let me) = phase else { return }
        guard !me.groups.isEmpty else {
            trips = []
            unreadableTrips = []
            return await liveActivities.endFinished(given: []) // in no group: nobody's trips to show
        }
        do {
            let answer = try await api.trips()
            trips = answer.trips
            unreadableTrips = answer.unreadable
            tripsLoadedAt = Date().timeIntervalSince1970
            await liveActivities.endFinished(given: trips, unreadable: unreadableTrips)
        } catch APIError.unauthorised {
            signedOutElsewhere()
        } catch {}
    }

    /// Testing → Send me a test Live Activity: the Worker pushes one to this person's own phones.
    /// Returns what to show (Apple's answer per phone, or why it couldn't be sent).
    func sendTestLiveActivity() async -> String {
        guard let api = tripAPI() else { return APIError.unauthorised.localizedDescription }
        isBusy = true
        defer { isBusy = false }
        do {
            let answer = try await api.sendTestLiveActivity()
            return answer.summary + (answer.results.contains { $0.status == 200 }
                ? "\n\nLock this phone: the Live Activity should appear within a few seconds." : "")
        } catch {
            return error.localizedDescription
        }
    }

    /// The API with this device's session, for TripController. nil when signed out.
    func tripAPI() -> KettleAPI? {
        guard let api, api.token != nil else { return nil }
        return api
    }

    /// The Worker no longer accepts this device's token.
    func signedOutElsewhere() {
        forgetSession()
        errorMessage = APIError.unauthorised.localizedDescription
    }

    // MARK: Plumbing

    private func client() throws -> KettleAPI {
        guard let api else { throw APIError.noServer }
        return api
    }

    @discardableResult
    private func perform(_ action: () async throws -> Void) async -> Bool {
        isBusy = true
        changes += 1
        defer { isBusy = false }
        do {
            try await action()
            return true
        } catch APIError.unauthorised {
            forgetSession()
            errorMessage = APIError.unauthorised.localizedDescription
        } catch {
            errorMessage = error.localizedDescription
        }
        return false
    }

    private func forgetSession() {
        Task { await liveActivities.endAll() }
        SessionKeychain.delete()
        api?.token = nil
        pendingSignIn = nil
        knownGroups.clear()
        removal = nil
        joins = nil
        trips = []
        unreadableTrips = []
        tripsLoadedAt = nil
        phase = .signedOut
    }
}
