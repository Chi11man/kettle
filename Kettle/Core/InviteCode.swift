import Foundation

/// Invite codes as the Worker makes them: 8 characters from an alphabet without look-alikes (no 0/O, 1/I/L),
/// shown as `XXXX-XXXX`. A code works once, within 48 hours.
enum InviteCode {
    static let alphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"

    /// `"k7pq m2xd"` → `"K7PQ-M2XD"`; nil if it can't be a code. Case, spaces and dashes don't matter.
    static func normalise(_ text: String) -> String? {
        let compact = text.uppercased().filter { !$0.isWhitespace && $0 != "-" }
        guard compact.count == 8, compact.allSatisfy({ alphabet.contains($0) }) else { return nil }
        return "\(compact.prefix(4))-\(compact.suffix(4))"
    }

    /// The code in what someone typed or pasted: a bare code, an invite link, an app link, or a shared message
    /// containing one of those.
    static func extract(from text: String) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let code = normalise(trimmed) { return code }
        for word in trimmed.split(whereSeparator: { $0.isWhitespace }).map(String.init) {
            let token = word.trimmingCharacters(in: CharacterSet(charactersIn: "()<>\"'.,;!?"))
            if let url = URL(string: token), url.scheme != nil, let code = fromURL(url) { return code }
            // Only the dashed form inside a sentence, so an ordinary 8-letter word is never taken for a code.
            if token.count == 9, token.contains("-"), let code = normalise(token) { return code }
        }
        return nil
    }

    /// The code in an invite link (`https://<server>/join/CODE`) or an app link (`<scheme>://join?code=CODE`).
    static func fromURL(_ url: URL) -> String? {
        if url.scheme == "https" {
            let parts = url.pathComponents // ["/", "join", "CODE"]
            guard parts.count == 3, parts[1] == "join" else { return nil }
            return normalise(parts[2])
        }
        guard url.host() == "join",
              let value = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                  .queryItems?.first(where: { $0.name == "code" })?.value else { return nil }
        return normalise(value)
    }

    /// The link to share: the Worker's /join page, whose button opens the app with the code.
    static func shareURL(code: String, server: URL) -> URL {
        server.appendingPathComponent("join").appendingPathComponent(code)
    }
}
