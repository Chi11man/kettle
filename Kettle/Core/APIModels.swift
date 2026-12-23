import Foundation

// What the v2 Worker answers (docs/households.md). Household and Member come from Shared/Models.swift.

/// `GET /v2/me` and most household calls.
struct Me: Decodable, Equatable, Sendable {
    let user: Member
    let household: Household?
}

/// `POST /v2/auth/apple`.
struct SignInResult: Decodable, Sendable {
    let token: String
    let user: Member
    let household: Household?

    var me: Me { Me(user: user, household: household) }
}

/// `POST /v2/households/invites`. `expiresAt` is Unix seconds.
struct Invite: Decodable, Equatable, Sendable {
    let code: String
    let expiresAt: Double

    var expiryDate: Date { Date(timeIntervalSince1970: expiresAt) }
}

/// Every error answer: `{ error, reason? }`.
struct ErrorBody: Decodable, Sendable {
    let error: String?
    let reason: String?
}

struct OK: Decodable, Sendable {
    let ok: Bool
}
