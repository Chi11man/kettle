import Foundation
import Testing

/// Records what the app sends and answers with a canned response.
actor FakeWorker {
    private(set) var requests: [URLRequest] = []
    private let status: Int
    private let body: String

    init(status: Int = 200, body: String) {
        self.status = status
        self.body = body
    }

    func answer(_ request: URLRequest) -> (Data, URLResponse) {
        requests.append(request)
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        return (Data(body.utf8), response)
    }

    nonisolated func api(token: String? = "kt2_session") -> KettleAPI {
        KettleAPI(server: URL(string: "https://kettle.example")!, token: token, transport: { request in
            await self.answer(request)
        })
    }

    var last: URLRequest { requests.last! }
}

private func json(_ request: URLRequest) -> [String: Any] {
    guard let body = request.httpBody,
          let object = try? JSONSerialization.jsonObject(with: body) as? [String: Any] else { return [:] }
    return object
}

private let meJSON = """
{"user":{"id":"u_1","displayName":"Alex"},
 "household":null,
 "groups":[{"id":"h_1","name":"Home","isMain":true,"members":[{"id":"u_1","displayName":"Alex"},{"id":"u_2","displayName":"Sam"}]}]}
"""

@Suite("Kettle API client")
struct KettleAPITests {
    @Test func deletingAnAccountSendsApplesCodeAndSaysWhatsLeftToDo() async throws {
        let worker = FakeWorker(body: #"{"ok":true,"appleDisconnected":true}"#)
        let done = try await worker.api().deleteAccount(appleCode: "one-time-code")
        #expect(done.appleDisconnected)
        #expect(!done.message.contains("Settings"))
        let request = await worker.last
        #expect(request.url?.path == "/v2/me/delete")
        #expect(json(request)["authorizationCode"] as? String == "one-time-code")

        // Apple couldn't be reached, or a Worker from before this.
        for body in [#"{"ok":true,"appleDisconnected":false}"#, #"{"ok":true}"#] {
            let worker = FakeWorker(body: body)
            let left = try await worker.api().deleteAccount(appleCode: nil)
            #expect(!left.appleDisconnected)
            #expect(left.message.contains("have been deleted"))
            #expect(left.message.contains("Sign in with Apple"))
            #expect(json(await worker.last).isEmpty)
        }
    }

    @Test func signInSendsTheTokenRawNonceAndNameWithoutASessionToken() async throws {
        let worker = FakeWorker(body: #"{"token":"kt2_new","user":{"id":"u_1","displayName":"Alex"},"household":null,"groups":[]}"#)
        let result = try await worker.api(token: nil)
            .signInWithApple(identityToken: "apple.jwt.here", nonce: "raw-nonce-1234567890", displayName: "Alex")
        #expect(result.token == "kt2_new")
        #expect(result.me == Me(user: Member(id: "u_1", displayName: "Alex"), groups: []))

        let request = await worker.last
        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "https://kettle.example/v2/auth/apple")
        #expect(request.value(forHTTPHeaderField: "Authorization") == nil)
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
        let body = json(request)
        #expect(body["identityToken"] as? String == "apple.jwt.here")
        #expect(body["nonce"] as? String == "raw-nonce-1234567890")
        #expect(body["displayName"] as? String == "Alex")
    }

    @Test func aNewAccountWithoutANameIsTold_nameNeeded() async {
        let worker = FakeWorker(status: 400, body: #"{"error":"A new account needs a name.","reason":"nameNeeded"}"#)
        await #expect(throws: APIError.nameNeeded) {
            try await worker.api(token: nil).signInWithApple(identityToken: "t", nonce: "n", displayName: nil)
        }
    }

    @Test func aRefusedAppleSignInIsNotMistakenForAnExpiredSession() async {
        let worker = FakeWorker(status: 401, body: #"{"error":"Sign in with Apple failed","reason":"expired"}"#)
        await #expect(throws: APIError.refused(status: 401, message: "Sign in with Apple failed", reason: "expired")) {
            try await worker.api(token: nil).signInWithApple(identityToken: "t", nonce: "n", displayName: nil)
        }
    }

    @Test func groupCallsSendThisDevicesSessionToken() async throws {
        let worker = FakeWorker(body: meJSON)
        let me = try await worker.api().join(code: "K7PQ-M2XD")
        #expect(me.groups.first?.members.map(\.displayName) == ["Alex", "Sam"])
        let request = await worker.last
        #expect(request.url?.path() == "/v2/groups/join")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer kt2_session")
        #expect(json(request)["code"] as? String == "K7PQ-M2XD")
    }

    @Test func eachCallGoesToItsEndpoint() async throws {
        let worker = FakeWorker(body: meJSON)
        let api = worker.api()
        _ = try await api.me()
        _ = try await api.createGroup(name: "Home")
        _ = try await api.renameGroup("h_1", to: "House")
        _ = try await api.setMain("h_1")
        _ = try await api.leaveGroup("h_1", newMain: "h_2")
        _ = try await api.rename(to: "Alex")
        _ = try await api.removeMember("u_2", from: "h_1")
        let requests = await worker.requests
        #expect(requests.map { "\($0.httpMethod!) \($0.url!.path())" }
            == ["GET /v2/me", "POST /v2/groups", "POST /v2/groups/rename", "POST /v2/groups/main", "POST /v2/groups/leave", "POST /v2/me",
                "POST /v2/groups/remove"])
        #expect(json(requests[1])["name"] as? String == "Home")
        #expect(json(requests[2]) as? [String: String] == ["groupId": "h_1", "name": "House"])
        #expect(json(requests[4]) as? [String: String] == ["groupId": "h_1", "newMainId": "h_2"])
        #expect(json(requests[6]) as? [String: String] == ["groupId": "h_1", "personId": "u_2"])
    }

    @Test func invitesSignOutAndDeletion() async throws {
        let invite = try await FakeWorker(body: #"{"code":"K7PQ-M2XD","expiresAt":1766427000}"#).api().createInvite(to: "h_1")
        #expect(invite == Invite(code: "K7PQ-M2XD", expiresAt: 1_766_427_000))

        let worker = FakeWorker(body: #"{"ok":true}"#)
        try await worker.api().signOut()
        _ = try await worker.api().deleteAccount(appleCode: nil)
        let paths = await worker.requests.map { $0.url!.path() }
        #expect(paths == ["/v2/auth/signout", "/v2/me/delete"])
    }

    @Test func unusedInvitesAreListedAndCancelled() async throws {
        let list = FakeWorker(body: #"{"invites":[{"code":"K7PQ-M2XD","createdBy":"u_2","expiresAt":1766427000}]}"#)
        let invites = try await list.api().invites(to: "h_1")
        #expect(await list.last.url?.absoluteString == "https://kettle.example/v2/groups/invites?groupId=h_1")
        let me = try await FakeWorker(body: meJSON).api().me()
        #expect(invites.first?.summary(in: me.groups[0], me: me).hasPrefix("Made by Sam · until ") == true)

        let worker = FakeWorker(body: #"{"ok":true}"#)
        try await worker.api().cancelInvite("K7PQ-M2XD", to: "h_1")
        #expect(await worker.last.url?.path() == "/v2/groups/invites/cancel")
        #expect(json(await worker.last) as? [String: String] == ["groupId": "h_1", "code": "K7PQ-M2XD"])
    }

    @Test func anInvalidSessionMeansSignInAgain() async {
        let worker = FakeWorker(status: 401, body: #"{"error":"Unauthorised"}"#)
        await #expect(throws: APIError.unauthorised) { try await worker.api().me() }
        // No token at all: nothing is sent.
        await #expect(throws: APIError.unauthorised) { try await worker.api(token: nil).me() }
        let sent = await worker.requests.count
        #expect(sent == 1)
    }

    @Test func theWorkersOwnMessageIsShown() async {
        let worker = FakeWorker(status: 404, body: #"{"error":"That invite code isn't valid. Ask for a new one."}"#)
        do {
            _ = try await worker.api().join(code: "2222-2222")
            Issue.record("expected an error")
        } catch {
            #expect(error.localizedDescription == "That invite code isn't valid. Ask for a new one.")
        }
    }

    @Test func noAnswerAndNonsenseAreReported() async {
        let offline = KettleAPI(server: URL(string: "https://kettle.example")!, token: "kt2_x",
                                transport: { _ in throw URLError(.notConnectedToInternet) })
        await #expect(throws: APIError.unreachable) { try await offline.me() }
        await #expect(throws: APIError.unexpected) { try await FakeWorker(body: "<html>").api().me() }
    }

    @Test("The places import uses the household token for v1 GET /places, and a wrong token signs no one out")
    func v1PlacesImport() async throws {
        let worker = FakeWorker(body: #"{"places":[{"id":"p1","name":"Home","address":"1 High St","mode":"drive"},{"id":"p2","name":"Work","address":"2 Station Rd","mode":"train","station":"RDG","lastLeg":"walk"}]}"#)
        let places = try await worker.api().v1Places(householdToken: "v1-household-token")
        #expect(places.map(\.name) == ["Home", "Work"])
        #expect(places[1].station == "RDG")
        let request = await worker.last
        #expect(request.httpMethod == "GET")
        #expect(request.url?.absoluteString == "https://kettle.example/places")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer v1-household-token")

        let wrong = FakeWorker(status: 401, body: #"{"error":"Unauthorised"}"#)
        await #expect(throws: APIError.refused(status: 401, message: "That household token wasn't accepted.", reason: nil)) {
            try await wrong.api().v1Places(householdToken: "nope")
        }
    }
}
