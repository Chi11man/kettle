import Foundation
import Testing

@Suite("A sign-out that can't reach the Worker is kept, and sent again")
struct PendingSignOutTests {
    /// Answers each path with its status (200 if not listed; nil: no connection).
    actor Server {
        private(set) var asked: [String] = []
        private(set) var tokens: Set<String> = []
        private var statuses: [String: Int?]
        init(_ statuses: [String: Int?] = [:]) { self.statuses = statuses }
        func set(_ statuses: [String: Int?]) { self.statuses = statuses }
        func answer(_ request: URLRequest) throws -> (Data, URLResponse) {
            let path = request.url!.path()
            asked.append(path)
            tokens.insert(request.value(forHTTPHeaderField: "Authorization") ?? "")
            guard let status = statuses[path] ?? 200 else { throw URLError(.notConnectedToInternet) }
            return (Data(#"{"ok":true}"#.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
        nonisolated var api: KettleAPI {
            KettleAPI(server: URL(string: "https://kettle.example")!, token: "kt2_someone_else", transport: { try await self.answer($0) })
        }
    }

    let pending = PendingSignOut(token: "kt2_old", userId: "u_sam", deviceId: "phone-1", finish: SavedFinish(how: .ended, trip: 10_000))
    let cancel = "/v2/trip/cancel", unregister = "/v2/push/unregister", signOut = "/v2/auth/signout"

    @Test("Ends the trip, takes the phone off, then ends the session, all with the old session's own token")
    func order() async {
        let server = Server()
        #expect(await pending.send(with: server.api, signedInAgain: false) == nil)
        #expect(await server.asked == [cancel, unregister, signOut])
        #expect(await server.tokens == ["Bearer kt2_old"])
    }

    @Test("Offline: all of it is kept. Then only what's left is sent")
    func offline() async throws {
        let server = Server([cancel: nil])
        #expect(await pending.send(with: server.api, signedInAgain: false) == pending)
        await server.set([unregister: 503])
        let left = try #require(await pending.send(with: server.api, signedInAgain: false))
        #expect(left.finish == nil)
        await server.set([signOut: 500])
        #expect(await left.send(with: server.api, signedInAgain: false) == left)
        await server.set([:])
        #expect(await left.send(with: server.api, signedInAgain: false) == nil)
    }

    @Test("A trip that's already over doesn't hold it up; a session that's gone needs nothing more")
    func refusals() async {
        let over = Server([cancel: 410])
        #expect(await pending.send(with: over.api, signedInAgain: false) == nil)
        #expect(await over.asked.last == signOut)
        let gone = Server([cancel: 401])
        #expect(await pending.send(with: gone.api, signedInAgain: false) == nil)
        #expect(await gone.asked == [cancel])
    }

    @Test("Signed in again as the same person: the phone stays registered for them")
    func again() async {
        let server = Server()
        #expect(await pending.send(with: server.api, signedInAgain: true) == nil)
        #expect(await server.asked == [cancel, signOut])
    }

    @Test("Survives being kept")
    func stored() throws {
        #expect(try JSONDecoder().decode([PendingSignOut].self, from: JSONEncoder().encode([pending])) == [pending])
    }
}

@MainActor @Suite("The end of a trip never overtakes an update")
struct UpdateInFlightTests {
    @Test("Waits for one that's nearly done")
    func waits() async {
        let updates = UpdateInFlight()
        var arrived = false
        let sending = Task { try await updates.send { try await Task.sleep(for: .milliseconds(50)); arrived = true } }
        await Task.yield()
        await updates.settle(patience: .seconds(5))
        #expect(arrived)
        _ = await sending.result
    }

    @Test("Cancels one that isn't, and it's over before the end goes")
    func cancels() async {
        let updates = UpdateInFlight()
        var over = false
        let sending = Task { try await updates.send { defer { over = true }; try await Task.sleep(for: .seconds(60)) } }
        await Task.yield()
        await updates.settle(patience: .milliseconds(20))
        #expect(over)
        await #expect(throws: CancellationError.self) { try await sending.value }
    }

    @Test("Nothing on its way: doesn't wait")
    func nothing() async {
        let start = ContinuousClock.now
        await UpdateInFlight().settle(patience: .seconds(5))
        #expect(ContinuousClock.now - start < .seconds(1))
    }
}
