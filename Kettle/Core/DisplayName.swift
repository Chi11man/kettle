import Foundation

/// Names people and households go by. The Worker accepts 1–30 characters (Unicode code points) after trimming.
enum DisplayName {
    static let maxLength = 30

    /// A place's name cut to what the Worker accepts ("Waitrose & Partners, High Street…" → 30 code points).
    static func shortened(_ text: String) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        var scalars = String.UnicodeScalarView()
        scalars.append(contentsOf: trimmed.unicodeScalars.prefix(maxLength))
        return clean(String(scalars))
    }

    /// The trimmed name, or nil if the Worker would refuse it.
    static func clean(_ text: String) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.unicodeScalars.count <= maxLength else { return nil }
        return trimmed
    }
}
