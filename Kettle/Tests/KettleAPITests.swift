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
 "household":{"id":"h_1","name":"Home","members":[{"id":"u_1","displayName":"Alex"},{"id":"u_2","displayName":"Sam"}]}}
"""

@Suite("Kettle API client")
struct KettleAPITests {
    @Test func signInSendsTheTokenRawNonceAndNameWithoutASessionToken() async throws {
        let worker = FakeWorker(body: #"{"token":"kt2_new","user":{"id":"u_1","displayName":"Alex"},"household":null}"#)
        let result = try await worker.api(token: nil)
            .signInWithApple(identityToken: "apple.jwt.here", nonce: "raw-nonce-1234567890", displayName: "Alex")
        #expect(result.token == "kt2_new")
        #expect(result.me == Me(user: Member(id: "u_1", displayName: "Alex"), household: nil))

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

    @Test func householdCallsSendThisDevicesSessionToken() async throws {
        let worker = FakeWorker(body: meJSON)
        let me = try await worker.api().join(code: "K7PQ-M2XD")
        #expect(me.household?.members.map(\.displayName) == ["Alex", "Sam"])
        let request = await worker.last
        #expect(request.url?.path() == "/v2/households/join")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer kt2_session")
        #expect(json(request)["code"] as? String == "K7PQ-M2XD")
    }

    @Test func eachCallGoesToItsEndpoint() async throws {
        let worker = FakeWorker(body: meJSON)
        let api = worker.api()
        _ = try await api.me()
        _ = try await api.createHousehold(name: "Home")
        _ = try await api.leaveHousehold()
        _ = try await api.rename(to: "Alex")
        let requests = await worker.requests
        #expect(requests.map { "\($0.httpMethod!) \($0.url!.path())" }
            == ["GET /v2/me", "POST /v2/households", "POST /v2/households/leave", "POST /v2/me"])
        #expect(json(requests[1])["name"] as? String == "Home")
    }

    @Test func invitesSignOutAndDeletion() async throws {
        let invite = try await FakeWorker(body: #"{"code":"K7PQ-M2XD","expiresAt":1766427000}"#).api().createInvite()
        #expect(invite == Invite(code: "K7PQ-M2XD", expiresAt: 1_766_427_000))

        let worker = FakeWorker(body: #"{"ok":true}"#)
        try await worker.api().signOut()
        try await worker.api().deleteAccount()
        let paths = await worker.requests.map { $0.url!.path() }
        #expect(paths == ["/v2/auth/signout", "/v2/me/delete"])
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
