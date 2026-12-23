import Foundation

/// Names people and households go by. The Worker accepts 1–30 characters (Unicode code points) after trimming.
enum DisplayName {
    static let maxLength = 30

    /// The trimmed name, or nil if the Worker would refuse it.
    static func clean(_ text: String) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.unicodeScalars.count <= maxLength else { return nil }
        return trimmed
    }
}
