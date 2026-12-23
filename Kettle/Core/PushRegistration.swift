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

    /// Signing out: this phone stops getting Live Activities for the household.
    func unregisterPush(device: PushDevice) async throws {
        struct Body: Encodable { let deviceId: String }
        let _: OK = try await sendAuthorised("POST", "/v2/push/unregister", body: Body(deviceId: device.id))
    }
}
