import Foundation
import Testing

@Suite("Live Activity push tokens: what this phone tells the Worker")
struct PushRegistrationTests {
    let phone = PushDevice(id: "3f2a9c1e-phone", env: "production")

    func body(_ request: URLRequest) -> [String: Any] {
        guard let data = request.httpBody,
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
        return object
    }

    @Test func tokensAreLowerCaseHex() {
        #expect(PushToken.hex(Data([0x00, 0x0f, 0xab, 0xff])) == "000fabff")
        #expect(PushToken.hex(Data()) == "")
    }

    @Test("The push-to-start token goes with this phone's id and APNs environment, and the session")
    func pushToStart() async throws {
        let worker = FakeWorker(body: #"{"ok":true}"#)
        try await worker.api().registerPushToStart(Data([0xde, 0xad, 0xbe, 0xef]), device: phone)
        let request = await worker.last
        #expect(request.url?.path() == "/v2/push/register")
        #expect(request.httpMethod == "POST")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer kt2_session")
        let sent = body(request)
        #expect(sent.count == 4)
        #expect(sent["deviceId"] as? String == "3f2a9c1e-phone")
        #expect(sent["env"] as? String == "production")
        #expect(sent["kind"] as? String == "start")
        #expect(sent["token"] as? String == "deadbeef")
    }

    @Test("An activity's token says whose trip it shows, and which trip (its departure time)")
    func activityToken() async throws {
        let worker = FakeWorker(body: #"{"ok":true}"#)
        try await worker.api().registerActivity(Data([0x01, 0x02]), travellerId: "u_sam", leftAt: 1_766_253_600, device: phone)
        let sent = body(await worker.last)
        #expect(sent["kind"] as? String == "activity")
        #expect(sent["token"] as? String == "0102")
        #expect(sent["travellerId"] as? String == "u_sam")
        #expect(sent["leftAt"] as? Double == 1_766_253_600)
    }

    @Test func unregisterSendsOnlyTheDeviceId() async throws {
        let worker = FakeWorker(body: #"{"ok":true}"#)
        try await worker.api().unregisterPush(device: phone)
        let request = await worker.last
        #expect(request.url?.path() == "/v2/push/unregister")
        #expect(body(request).count == 1)
        #expect(body(request)["deviceId"] as? String == "3f2a9c1e-phone")
    }

    @Test func needsASession() async {
        await #expect(throws: APIError.unauthorised) {
            try await FakeWorker(body: "{}").api(token: nil).registerPushToStart(Data([1]), device: phone)
        }
    }

    @Test("The phone's id is made once and kept")
    func deviceIdIsStable() throws {
        let defaults = try #require(UserDefaults(suiteName: "push-test-\(UUID().uuidString)"))
        let first = PushDevice.thisPhone(defaults)
        #expect(first.id.count == 36)
        #expect(PushDevice.thisPhone(defaults) == first)
        #expect(["production", "development"].contains(first.env))
    }
}
