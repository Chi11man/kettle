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

    @Test("Live Activities off: the start token is sent as null, not left out")
    func activitiesOff() async throws {
        let worker = FakeWorker(body: #"{"ok":true}"#)
        try await worker.api().registerActivitiesOff(device: PushDevice(id: "phone-1234", env: "production"))
        let body = try JSONSerialization.jsonObject(with: await worker.last.httpBody!) as! [String: Any]
        #expect(body["token"] is NSNull && body["kind"] as? String == "start" && body["deviceId"] as? String == "phone-1234")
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

    @Test("A lost connection or a server error is tried again; a refusal isn't")
    @MainActor func retries() async {
        let quick: [Duration] = [.zero, .zero]
        var tries = 0
        #expect(await PushRetry.run(delays: quick) {
            tries += 1
            if tries < 3 { throw APIError.unreachable }
        })
        #expect(tries == 3)

        tries = 0
        #expect(await !PushRetry.run(delays: quick) {
            tries += 1
            throw APIError.refused(status: 503, message: "", reason: nil)
        })
        #expect(tries == 3) // the first try and both retries

        for refusal in [APIError.unauthorised, .refused(status: 403, message: "", reason: nil)] {
            tries = 0
            #expect(await !PushRetry.run(delays: quick) {
                tries += 1
                throw refusal
            })
            #expect(tries == 1)
        }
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

@Suite("Push status: the Account screen's debug line")
struct PushStatusTests {
    @Test func registeredOnceSent() {
        var status = PushStatus(activitiesEnabled: true, remote: .done, startTokenReceived: true, signedIn: true)
        status.sent = .done
        #expect(status.summary == "Push token: registered ✓")
    }

    @Test func namesTheFirstThingMissing() {
        var status = PushStatus()
        #expect(status.summary == "Push token: not registered (not signed in)")
        status.signedIn = true
        #expect(status.summary == "Push token: not registered (waiting for APNs registration)")
        status.remote = .done
        #expect(status.summary == "Push token: not registered (waiting for iOS to give a push-to-start token)")
        status.startTokenReceived = true
        #expect(status.summary == "Push token: not registered (sending to server…)")
        status.sent = .failed("Not Found")
        #expect(status.summary == "Push token: not registered (sending to server failed: Not Found)")
        status.remote = .failed("no aps-environment")
        #expect(status.summary == "Push token: not registered (APNs registration failed: no aps-environment)")
        status.activitiesEnabled = false
        #expect(status.summary == "Push token: not registered (Live Activities are off in Settings)")
    }
}

@Suite("Test Live Activity: the Account screen's button")
struct TestPushTests {
    @Test func asksTheWorkerAndSaysWhatAppleSaid() async throws {
        let worker = FakeWorker(body: #"{"sent":2,"results":[{"device":"3f2a9c1e","token":"…beef","env":"production","status":200,"apnsId":"A1"},{"device":"77aa0b1c","token":"…0042","env":"production","status":400,"reason":"BadDeviceToken"}]}"#)
        let answer = try await worker.api().sendTestLiveActivity()
        let request = await worker.last
        #expect(request.url?.path() == "/v2/push/test")
        #expect(request.httpMethod == "POST")
        #expect(answer.sent == 2)
        #expect(answer.summary == "Phone 3f2a9c1e (token …beef): accepted by Apple\nPhone 77aa0b1c (token …0042): refused: 400 BadDeviceToken")
    }

    @Test func nothingToSendTo() {
        #expect(TestPushAnswer(sent: 0, results: []).summary.contains("no push-to-start token"))
    }
}
