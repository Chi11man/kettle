import Foundation

// What the v2 Worker answers (docs/households.md). PeopleGroup and Member come from Shared/Models.swift.

/// `GET /v2/me` and most group calls. `groups` is in the order they were joined.
struct Me: Decodable, Equatable, Sendable {
    let user: Member
    let groups: [PeopleGroup]
}

/// `POST /v2/auth/apple`.
struct SignInResult: Decodable, Sendable {
    let token: String
    let user: Member
    let groups: [PeopleGroup]

    var me: Me { Me(user: user, groups: groups) }
}

/// `POST /v2/groups/invites`. `expiresAt` is Unix seconds.
struct Invite: Decodable, Equatable, Sendable {
    let code: String
    let expiresAt: Double

    var expiryDate: Date { Date(timeIntervalSince1970: expiresAt) }
}

/// `GET /v2/groups/invites`: an unused code this person can cancel.
struct OpenInvite: Decodable, Equatable, Sendable, Identifiable {
    let code: String
    let createdBy: Member.ID
    let expiresAt: Double

    var id: String { code }

    /// "Made by Kim · until 30 Dec at 18:40"
    func summary(in group: PeopleGroup, me: Me) -> String {
        let maker = createdBy == me.user.id ? "you" : group.members.first { $0.id == createdBy }?.displayName ?? "someone"
        let until = Date(timeIntervalSince1970: expiresAt).formatted(date: .abbreviated, time: .shortened)
        return "Made by \(maker) · until \(until)"
    }
}

/// Every error answer: `{ error, reason? }`.
struct ErrorBody: Decodable, Sendable {
    let error: String?
    let reason: String?
}

struct OK: Decodable, Sendable {
    let ok: Bool
}
