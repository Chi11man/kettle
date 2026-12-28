import Foundation

/// The Worker's note of whether one other member has been sent this trip (`sentTo` in `GET /v2/trips`).
struct SentTo: Decodable, Hashable, Sendable {
    let id: String
    /// Apple accepted it for at least one of their phones. Not that they've seen it.
    let sent: Bool
    let reason: String?
}

/// Another member of the household, and whether this trip has reached them, for the traveller's screen.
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

    /// With no word from the Worker for this long after Go, stop saying "Sending…".
    static let patience: Double = 60

    /// `sentTo`: nil until the Worker has said anything about this trip.
    static func list(others: [Member], sentTo: [SentTo]?, startedAt: Double, now: Double) -> [Watcher] {
        others.map { member in
            let status: Status
            if let answer = sentTo?.first(where: { $0.id == member.id }) {
                status = answer.sent ? .sent : .failed(why(answer.reason))
            } else {
                status = now - startedAt < patience ? .sending : .failed("no answer from the server yet")
            }
            return Watcher(id: member.id, name: member.displayName, status: status)
        }
    }

    private static func why(_ reason: String?) -> String {
        switch reason {
        case "noDevice": "no phone registered"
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
