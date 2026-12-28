import Foundation

/// This phone, as the Worker knows it for Live Activity pushes: a random id made on first use (not a hardware
/// id), and which APNs to use. TestFlight and App Store builds are Release builds and use production APNs;
/// builds run from Xcode use the sandbox.
struct PushDevice: Equatable, Sendable {
    let id: String
    let env: String

    static let buildEnv: String = {
        #if DEBUG
        "development"
        #else
        "production"
        #endif
    }()

    /// The id is kept in this app's own defaults, so it survives sign-out and is new after a reinstall.
    static func thisPhone(_ defaults: UserDefaults = .standard) -> PushDevice {
        let key = "pushDeviceId"
        if let id = defaults.string(forKey: key), !id.isEmpty { return PushDevice(id: id, env: buildEnv) }
        let id = UUID().uuidString.lowercased()
        defaults.set(id, forKey: key)
        return PushDevice(id: id, env: buildEnv)
    }
}

enum PushToken {
    /// APNs tokens go to the Worker as lower-case hex.
    static func hex(_ data: Data) -> String {
        data.map { byte in
            let digits = String(byte, radix: 16)
            return byte < 16 ? "0" + digits : digits
        }.joined()
    }
}

extension KettleAPI {
    private struct Registration: Encodable {
        let deviceId: String
        let env: String
        let kind: String
        let token: String
        let travellerId: String?
        let leftAt: Double?
    }

    /// Live Activities are switched off on this phone: the Worker drops its start token, and can then tell a
    /// traveller why this person wasn't reached.
    func registerActivitiesOff(device: PushDevice) async throws {
        struct Body: Encodable {
            let deviceId: String
            let env: String
            enum Key: CodingKey { case deviceId, env, kind, token }
            func encode(to encoder: any Encoder) throws {
                var fields = encoder.container(keyedBy: Key.self)
                try fields.encode(deviceId, forKey: .deviceId)
                try fields.encode(env, forKey: .env)
                try fields.encode("start", forKey: .kind)
                try fields.encodeNil(forKey: .token) // a plain optional would leave it out
            }
        }
        let _: OK = try await sendAuthorised("POST", "/v2/push/register", body: Body(deviceId: device.id, env: device.env))
    }

    /// The token that lets the Worker start a Live Activity on this phone when someone else sets off.
    func registerPushToStart(_ token: Data, device: PushDevice) async throws {
        let body = Registration(deviceId: device.id, env: device.env, kind: "start", token: PushToken.hex(token),
                                travellerId: nil, leftAt: nil)
        let _: OK = try await sendAuthorised("POST", "/v2/push/register", body: body)
    }

    /// A running Live Activity's own token, for that trip's updates and end.
    func registerActivity(_ token: Data, travellerId: String, leftAt: Double, device: PushDevice) async throws {
        let body = Registration(deviceId: device.id, env: device.env, kind: "activity", token: PushToken.hex(token),
                                travellerId: travellerId, leftAt: leftAt)
        let _: OK = try await sendAuthorised("POST", "/v2/push/register", body: body)
    }

    /// Signing out: this phone stops getting Live Activities for others' trips.
    func unregisterPush(device: PushDevice) async throws {
        struct Body: Encodable { let deviceId: String }
        let _: OK = try await sendAuthorised("POST", "/v2/push/unregister", body: Body(deviceId: device.id))
    }
}

/// Tries a push registration again when the network or the server let it down: a phone just woken by a
/// push-to-start may not have a connection yet. A refusal (signed out, not in a group with them) isn't retried.
enum PushRetry {
    static let delays: [Duration] = [.seconds(1), .seconds(3), .seconds(8)]

    static func isWorthRetrying(_ error: any Error) -> Bool {
        switch error {
        case APIError.unreachable: true
        case APIError.refused(let status, _, _): status == 429 || status >= 500
        default: false
        }
    }

    /// Runs `action`, retrying after each delay. True once it succeeds.
    @MainActor @discardableResult
    static func run(delays: [Duration] = PushRetry.delays, _ action: @MainActor () async throws -> Void) async -> Bool {
        var remaining = delays[...]
        while true {
            do {
                try await action()
                return true
            } catch {
                guard isWorthRetrying(error), let delay = remaining.popFirst() else { return false }
                do { try await Task.sleep(for: delay) } catch { return false }
            }
        }
    }
}

/// Where this phone's Live Activity registration has got to, for the Account screen's debug line.
/// Each step is filled in as it happens; `summary` names the first thing that's missing.
struct PushStatus: Equatable, Sendable {
    enum Step: Equatable, Sendable {
        case waiting
        case done
        case failed(String)
    }

    /// Settings → Two Sugars → Live Activities. nil until checked.
    var activitiesEnabled: Bool?
    /// Notification permission: asked while getting started, or from the main screen.
    var notifications: NotificationPermission = .unknown
    /// `registerForRemoteNotifications`: iOS hands over a device token, or says why not.
    var remote: Step = .waiting
    /// Whether iOS has given a push-to-start token yet (`pushToStartTokenUpdates`).
    var startTokenReceived = false
    /// Sending that token to the Worker.
    var sent: Step = .waiting
    var signedIn = false

    var isRegistered: Bool { sent == .done }

    var summary: String {
        if isRegistered { return "Push token: registered ✓" }
        return "Push token: not registered (\(reason))"
    }

    private var reason: String {
        if activitiesEnabled == false { return "Live Activities are off in Settings" }
        if case .failed(let why) = remote { return "APNs registration failed: \(why)" }
        if case .failed(let why) = sent { return "sending to server failed: \(why)" }
        if !signedIn { return "not signed in" }
        if !startTokenReceived {
            if remote == .waiting { return "waiting for APNs registration" }
            return "waiting for iOS to give a push-to-start token"
        }
        return "sending to server…"
    }
}

/// The Worker's answer to a test push (`POST /v2/push/test`): one result per phone of this person.
struct TestPushAnswer: Decodable, Equatable, Sendable {
    struct Result: Decodable, Equatable, Sendable {
        let device: String
        let token: String
        let status: Int
        let reason: String?
        let apnsId: String?
    }
    let sent: Int
    let results: [Result]

    /// One line for an alert: what Apple said for each phone.
    var summary: String {
        if results.isEmpty { return "The server has no push-to-start token for you yet, so nothing was sent." }
        return results.map { r in
            let outcome = r.status == 200 ? "accepted by Apple" : "refused: \(r.status) \(r.reason ?? "")"
            return "Phone \(r.device) (token \(r.token)): \(outcome)"
        }.joined(separator: "\n")
    }
}

extension KettleAPI {
    /// Asks the Worker to send a test Live Activity, by push-to-start, to this person's own phones.
    func sendTestLiveActivity() async throws -> TestPushAnswer {
        struct Empty: Encodable {}
        return try await sendAuthorised("POST", "/v2/push/test", body: Empty())
    }
}
