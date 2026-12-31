import Foundation

/// What the others are told about a destination that isn't a saved place: suggested here, and the traveller can change it
/// before Go. Never a house number, a house name or a postcode: a street, an area or a business says enough. Built only
/// from the parts Apple Maps gives separately, never from its own one-line name, which for a home is the address.
struct PlaceParts: Hashable, Sendable {
    /// Its name, if Apple Maps lists it as a business, station, park or other public place. nil for an address.
    var business: String?
    var street: String?
    var houseNumber: String?
    /// The neighbourhood, or the town.
    var area: String?
    var postcode: String?

    /// A copied link's name can be a house's, so it's only taken as a business if Apple Maps lists one called that right
    /// there. Then it goes by Apple's name for it.
    static func business(named name: String?, among nearby: [String]) -> String? {
        guard let name = name.map(plain), !name.isEmpty else { return nil }
        // Google may put the address after the name.
        return nearby.first { !plain($0).isEmpty && plain($0) == name } ?? nearby.first { !plain($0).isEmpty && name.hasPrefix(plain($0) + " ") }
    }

    private static func plain(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil).replacingOccurrences(of: "&", with: " and ")
            .replacingOccurrences(of: "['’]", with: "", options: .regularExpression)
            .split { !$0.isLetter && !$0.isNumber }.joined(separator: " ")
    }
}

enum SharedName {
    static let fallback = "Destination"

    /// The first of business, street and area with anything left once the private parts are taken out.
    static func suggestion(for parts: PlaceParts?) -> String {
        guard let parts else { return fallback }
        for text in [parts.business, parts.street, parts.area] {
            guard let text else { continue }
            let isBusiness = text == parts.business
            if let name = clean(text, parts, isBusiness: isBusiness) { return name }
        }
        return fallback
    }

    /// What's sent: exactly what the traveller left in the box, or "Destination" if that's nothing.
    static func toSend(_ typed: String) -> String { DisplayName.shortened(typed) ?? fallback }

    private static func clean(_ text: String, _ parts: PlaceParts, isBusiness: Bool) -> String? {
        var text = text.replacingOccurrences(of: ukPostcode, with: " ", options: [.regularExpression, .caseInsensitive])
        for postcode in [parts.postcode, parts.postcode?.split(separator: " ").first.map(String.init)] {
            guard let postcode, !postcode.isEmpty else { continue }
            text = text.replacingOccurrences(of: word(postcode), with: " ", options: [.regularExpression, .caseInsensitive])
        }
        // "Studio 54" keeps its number. A business listed under its own address doesn't.
        let isItsAddress = parts.street.map { text.range(of: $0, options: .caseInsensitive) != nil } ?? false
        if !isBusiness || isItsAddress {
            text = text.replacingOccurrences(of: leadingNumber, with: "", options: [.regularExpression, .caseInsensitive])
            if let number = parts.houseNumber, !number.isEmpty {
                text = text.replacingOccurrences(of: word(number), with: " ", options: [.regularExpression, .caseInsensitive])
            }
        }
        text = text.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: " ,.-–/"))
        // A number on its own names nobody's street.
        guard text.contains(where: \.isLetter) else { return nil }
        return DisplayName.shortened(text)
    }

    /// As a whole word, whatever characters are in it.
    private static func word(_ text: String) -> String { "(?<![\\w])" + NSRegularExpression.escapedPattern(for: text) + "(?![\\w])" }
    private static let ukPostcode = "\\b[A-Z]{1,2}[0-9][A-Z0-9]?\\s*[0-9][A-Z]{2}\\b"
    /// "12", "12a", "12-14", "Flat 3, 12", but not "1st Avenue" or "A4".
    private static let leadingNumber = "^\\s*((flat|unit|apartment|apt\\.?|suite|no\\.?|number)\\s+\\w+\\b[\\s,]*)?([0-9]+[a-z]?(\\s*[-–/]\\s*[0-9]+[a-z]?)?\\b[\\s,]*)*"
}
