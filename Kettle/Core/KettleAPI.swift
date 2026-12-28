import Foundation

/// What went wrong talking to the Worker, in words fit to show.
enum APIError: Error, Equatable, LocalizedError {
    /// This build has no server address (see ServerConfig).
    case noServer
    /// The session token is no longer valid (signed out elsewhere, or the account was deleted): sign in again.
    case unauthorised
    /// Sign-in for a new account: ask for a name, then retry with the same identity token and nonce.
    case nameNeeded
    /// The Worker said no; `message` is its own, written to be shown.
    case refused(status: Int, message: String, reason: String?)
    /// The trip being updated is over (arrived, ended or expired). It can't be brought back.
    case tripEnded
    /// No answer: offline, timed out, or cancelled.
    case unreachable
    /// An answer this app doesn't understand.
    case unexpected

    var errorDescription: String? {
        switch self {
        case .noServer: "This build of \(Config.appName) doesn't know its server address."
        case .unauthorised: "You've been signed out. Sign in again."
        case .nameNeeded: "Choose the name others will see."
        case .refused(_, let message, _): message
        case .tripEnded: "That trip has ended."
        case .unreachable: "Can't reach \(Config.appName). Check your connection and try again."
        case .unexpected: "Something went wrong. Try again."
        }
    }
}

/// Sends a request and returns the raw answer. URLSession in the app; a fake in tests.
typealias Transport = @Sendable (URLRequest) async throws -> (Data, URLResponse)

/// The v2 Worker API (docs/households.md), plus the one v1 call the places import needs.
/// Every call except sign-in sends this device's session token as `Authorization: Bearer kt2_…`.
struct KettleAPI: Sendable {
    let server: URL
    var token: String?
    var transport: Transport = { try await URLSession.shared.data(for: $0) }

    // MARK: Sign-in and account

    func signInWithApple(identityToken: String, nonce: String, displayName: String?) async throws -> SignInResult {
        struct Body: Encodable { let identityToken: String; let nonce: String; let displayName: String? }
        let body = Body(identityToken: identityToken, nonce: nonce, displayName: displayName)
        return try await send("POST", "/v2/auth/apple", body: body, bearer: nil)
    }

    func me() async throws -> Me {
        try await send("GET", "/v2/me", bearer: try sessionToken())
    }

    func rename(to displayName: String) async throws -> Me {
        struct Body: Encodable { let displayName: String }
        return try await send("POST", "/v2/me", body: Body(displayName: displayName), bearer: try sessionToken())
    }

    /// Ends this device's session only.
    func signOut() async throws {
        let _: OK = try await send("POST", "/v2/auth/signout", bearer: try sessionToken())
    }

    /// Leaves the household and deletes the account, its sessions and its trip.
    func deleteAccount() async throws {
        let _: OK = try await send("POST", "/v2/me/delete", bearer: try sessionToken())
    }

    // MARK: Households

    func createHousehold(name: String) async throws -> Me {
        struct Body: Encodable { let name: String }
        return try await send("POST", "/v2/households", body: Body(name: name), bearer: try sessionToken())
    }

    func createInvite() async throws -> Invite {
        try await send("POST", "/v2/households/invites", bearer: try sessionToken())
    }

    func join(code: String) async throws -> Me {
        struct Body: Encodable { let code: String }
        return try await send("POST", "/v2/households/join", body: Body(code: code), bearer: try sessionToken())
    }

    func leaveHousehold() async throws -> Me {
        try await send("POST", "/v2/households/leave", bearer: try sessionToken())
    }

    // MARK: Trips (times only, never places)

    enum TripCall: Sendable {
        /// Someone tapped Go: the only thing that starts a trip.
        case start
        /// A new window for the trip that left then. Refused (`tripEnded`) once that trip is over.
        case update(leftAt: Double?)
    }

    /// Starts or updates this person's trip. The answer's `leftAt` identifies it from then on.
    func sendTrip(_ call: TripCall, destinationName: String, mode: TravelMode, window: ArrivalWindow) async throws -> SharedTrip {
        struct Body: Encodable {
            let destinationName: String; let mode: TravelMode; let etaEarly: Double; let etaLate: Double
            var start: Bool?
            var leftAt: Double?
        }
        struct Answer: Decodable { let trip: SharedTrip }
        var body = Body(destinationName: destinationName, mode: mode, etaEarly: window.etaEarly, etaLate: window.etaLate)
        switch call {
        case .start: body.start = true
        case .update(let leftAt): body.leftAt = leftAt
        }
        let answer: Answer = try await send("POST", "/v2/trip", body: body, bearer: try sessionToken())
        return answer.trip
    }

    /// "Yes, still going": keeps the trip that left then open until `until`. Refused (`tripEnded`) once it's over.
    func extendTrip(leftAt: Double, until: Double) async throws {
        struct Body: Encodable { let leftAt: Double; let until: Double }
        let _: OK = try await send("POST", "/v2/trip/extend", body: Body(leftAt: leftAt, until: until), bearer: try sessionToken())
    }

    func cancelTrip() async throws {
        let _: OK = try await send("POST", "/v2/trip/cancel", bearer: try sessionToken())
    }

    /// Marks the trip arrived. Already finished (404) counts as done.
    func arrived() async throws {
        do {
            let _: OK = try await send("POST", "/v2/trip/arrived", bearer: try sessionToken())
        } catch APIError.refused(status: 404, message: _, reason: _) {
            return
        }
    }

    /// The household's trips, this person's own included (`mine`).
    func trips() async throws -> TripsAnswer {
        try await send("GET", "/v2/trips", bearer: try sessionToken())
    }

    // MARK: v1 import

    /// The saved places from the Kettle web app (v1 `GET /places`), with the v1 household token. They never
    /// include coordinates. The token is used for this one request and not kept.
    func v1Places(householdToken: String) async throws -> [V1Place] {
        struct Answer: Decodable { let places: [V1Place] }
        do {
            let answer: Answer = try await send("GET", "/places", bearer: householdToken)
            return answer.places
        } catch APIError.unauthorised {
            // Not this device's session: a wrong household token must not sign anyone out.
            throw APIError.refused(status: 401, message: "That household token wasn't accepted.", reason: nil)
        }
    }

    // MARK: Plumbing

    /// A request with this device's session, for calls defined in other files (push registration).
    func sendAuthorised<Answer: Decodable>(_ method: String, _ path: String, body: (any Encodable)? = nil) async throws -> Answer {
        try await send(method, path, body: body, bearer: try sessionToken())
    }

    private func sessionToken() throws -> String {
        guard let token, !token.isEmpty else { throw APIError.unauthorised }
        return token
    }

    private func send<Answer: Decodable>(_ method: String, _ path: String, body: (any Encodable)? = nil,
                                         bearer: String?) async throws -> Answer {
        guard let url = URL(string: server.absoluteString + path) else { throw APIError.unexpected }
        var request = URLRequest(url: url, timeoutInterval: 20)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let bearer { request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }

        let answer: (Data, URLResponse)
        do {
            answer = try await transport(request)
        } catch {
            throw APIError.unreachable
        }
        let (data, response) = answer
        guard let http = response as? HTTPURLResponse else { throw APIError.unexpected }

        if (200..<300).contains(http.statusCode) {
            do {
                return try JSONDecoder().decode(Answer.self, from: data)
            } catch {
                throw APIError.unexpected
            }
        }
        let error = try? JSONDecoder().decode(ErrorBody.self, from: data)
        if error?.reason == "nameNeeded" { throw APIError.nameNeeded }
        // A 401 with a reason is a refused Apple sign-in; without one, the session token isn't valid.
        if http.statusCode == 401, error?.reason == nil { throw APIError.unauthorised }
        if http.statusCode == 410 { throw APIError.tripEnded }
        throw APIError.refused(status: http.statusCode,
                               message: error?.error ?? "The server answered \(http.statusCode). Try again.",
                               reason: error?.reason)
    }
}
