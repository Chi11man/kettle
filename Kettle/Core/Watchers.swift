import Foundation

/// The Worker's note of whether one other member has been sent this trip (`sentTo` in the answer to Go, and in
/// `GET /v2/trips`).
struct SentTo: Decodable, Hashable, Sendable {
    let id: String
    /// Apple accepted it for at least one of their phones. Not that they've seen it.
    let sent: Bool
    let reason: String?

    /// What's known, with a newer answer laid over it. `GET /v2/trips` can be a minute behind the answer to Go, so
    /// someone it leaves out keeps what they had, and "sent" is never taken back.
    static func merged(_ known: [SentTo], with latest: [SentTo]) -> [SentTo] {
        known.filter { old in old.sent || !latest.contains { $0.id == old.id } }
            + latest.filter { new in !known.contains { $0.id == new.id && $0.sent } }
    }
}

/// Someone this trip is shared with, and whether this trip has reached them, for the traveller's screen.
struct Watcher: Identifiable, Equatable, Sendable {
    enum Status: Equatable, Sendable {
        case sending, sent
        case failed(String)
    }

    let id: String
    let name: String
    let status: Status

    var text: String {
        switch status {
        case .sending: "Sending to \(name)…"
        case .sent: "Sent to \(name)"
        case .failed(let why): "Couldn't reach \(name): \(why)"
        }
    }

    /// When to look again after Go while anyone's status is missing: seconds between looks, 30 in all.
    static let rechecks: [Double] = [1, 2, 3, 5, 8, 11]

    /// Someone missing from `sentTo` is still "Sending…": no word from the Worker isn't bad news. `audience`: the people the
    /// trip is for, so that someone who joined after Go isn't listed. nil: not known, so everyone in its groups.
    static func list(others: [Member], audience: [String]? = nil, sentTo: [SentTo]) -> [Watcher] {
        others.filter { audience?.contains($0.id) ?? true }.map { member in
            let status: Status
            if let answer = sentTo.first(where: { $0.id == member.id }) {
                status = answer.sent ? .sent : .failed(why(answer.reason))
            } else {
                status = .sending
            }
            return Watcher(id: member.id, name: member.displayName, status: status)
        }
    }

    private static func why(_ reason: String?) -> String {
        switch reason {
        case "noDevice": "app not set up on their phone"
        case "off": "notifications off"
        case "refused": "Apple didn't accept it"
        default: "sending isn't set up on the server"
        }
    }

    /// One short line for the Live Activity: trouble first, then anything still going. nil: no one to send to.
    static func line(_ watchers: [Watcher]) -> String? {
        guard !watchers.isEmpty else { return nil }
        let failed = watchers.filter { if case .failed = $0.status { true } else { false } }
        if !failed.isEmpty { return "Couldn't reach \(names(failed))" }
        if watchers.contains(where: { $0.status == .sending }) { return "Sending…" }
        return "Sent to \(names(watchers))"
    }

    private static func names(_ watchers: [Watcher]) -> String {
        watchers.count > 2 ? "\(watchers.count) people" : watchers.map(\.name).joined(separator: " and ")
    }
}
