import Foundation

/// A place as words, from a copied link that gives no point: its name and its address, kept apart. Google puts both in one
/// line ("Example Arms, 12 Example Rd, Reading RG1 1AA"), so that has to be split, and a name can hold commas of its own.
/// Where it isn't clear, it's left whole rather than guessed at.
struct LinkedText: Hashable, Sendable {
    /// Everything, as the link has it.
    let text: String
    private(set) var name: String?
    private(set) var address: String?
    /// "12 Example Rd": where in the address it says so.
    private(set) var street: String?
    private(set) var town: String?
    private(set) var postcode: String?

    /// Name and address in one line, or either alone.
    init(_ line: String) {
        text = line
        let parts = Self.parts(line)
        guard let start = Self.addressStart(in: parts) else {
            // No street. A postcode still shows where the name ends; without one, "Smith, Jones" could be all name.
            readTown(parts)
            guard postcode != nil else {
                name = parts.isEmpty ? nil : line
                return
            }
            let place = parts.count > 1 ? parts.count - (Self.withoutPostcode(parts.last!).isEmpty ? 2 : 1) : parts.count
            let before = Self.withoutPostcode(parts[..<place].joined(separator: ", "))
            if !before.isEmpty {
                name = before
                address = parts.count > place ? parts[place...].joined(separator: ", ") : postcode
            } else {
                address = line
            }
            return
        }
        name = start > 0 ? parts[..<start].joined(separator: ", ") : nil
        address = parts[start...].joined(separator: ", ")
        readAddress(Array(parts[start...]))
    }

    /// Told apart by the link itself.
    init(name: String?, address: String?) {
        guard let name, let address else {
            self.init(name ?? address ?? "")
            return
        }
        self.init(text: "\(name), \(address)", name: name, address: address)
        readAddress(Self.parts(address))
    }

    private init(text: String, name: String, address: String) {
        self.text = text
        self.name = name
        self.address = address
    }

    // MARK: Reading it

    private mutating func readAddress(_ parts: [String]) {
        // "12 Example Rd, Muswell Hill": the first, as an area's name can look like a street.
        let line = parts.firstIndex { Self.startsWithNumber($0) && Self.isStreet($0) }
            ?? parts.firstIndex(where: Self.startsWithNumber) ?? parts.firstIndex(where: Self.isStreet)
        street = line.map { Self.withoutPostcode(parts[$0]) }
        readTown(line.map { Array(parts[$0...]) } ?? ([""] + parts))
    }

    /// The last part that isn't a postcode, after the first (the name or the street).
    private mutating func readTown(_ parts: [String]) {
        postcode = parts.reversed().lazy.compactMap(Self.postcode).first
        town = parts.dropFirst().map(Self.withoutPostcode).last { !$0.isEmpty && $0.contains(where: \.isLetter) }
    }

    private static func parts(_ line: String) -> [String] {
        var parts = line.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        let countries = ["uk", "united kingdom", "great britain", "england", "scotland", "wales", "northern ireland"]
        while parts.count > 1, let last = parts.last, countries.contains(last.lowercased()) { parts.removeLast() }
        return parts
    }

    /// Which part the address begins at. The surest sign first: "7 Example Burger, 60 High St" is a name, then an address.
    private static func addressStart(in parts: [String]) -> Int? {
        let line = parts.firstIndex { startsWithNumber($0) && isStreet($0) }
            ?? parts.indices.dropFirst().first { startsWithNumber(parts[$0]) }
            ?? parts.indices.dropFirst().first { isStreet(parts[$0]) }
            ?? parts.indices.first { startsWithNumber(parts[$0]) || (parts.count > 1 && isStreet(parts[$0])) }
        guard let line else { return nil }
        return parts[..<line].firstIndex { matches("^(flat|unit|suite|apartment|apt)\\.? \\w*[0-9]", $0) } ?? line
    }

    private static func startsWithNumber(_ part: String) -> Bool { matches("^[0-9]+[a-z]?( ?[-–/] ?[0-9]+[a-z]?)? +\\p{L}", part) }

    private static func isStreet(_ part: String) -> Bool {
        let words = PlaceWords.list(withoutPostcode(part))
        return words.count > 1 && PlaceWords.streets.contains(words.last!)
    }

    private static let postcodePattern = "\\b[A-Z]{1,2}[0-9][A-Z0-9]? ?[0-9][A-Z]{2}\\b"

    private static func postcode(in part: String) -> String? {
        guard let found = part.range(of: postcodePattern, options: [.regularExpression, .caseInsensitive]) else { return nil }
        let letters = part[found].uppercased().filter { $0 != " " }
        return "\(letters.dropLast(3)) \(letters.suffix(3))"
    }

    private static func withoutPostcode(_ part: String) -> String {
        part.replacingOccurrences(of: postcodePattern, with: "", options: [.regularExpression, .caseInsensitive])
            .trimmingCharacters(in: CharacterSet(charactersIn: " ,"))
    }

    private static func matches(_ pattern: String, _ part: String) -> Bool {
        part.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil
    }
}

/// Words to compare places by: "St." and "Street", "Café" and "Cafe", "King's" and "Kings" are the same.
enum PlaceWords {
    static let streets: Set<String> = [
        "street", "road", "avenue", "lane", "drive", "place", "square", "close", "court", "crescent", "gardens", "terrace", "grove",
        "way", "hill", "row", "mews", "parade", "walk", "highway", "broadway", "embankment", "quay", "yard", "rise",
    ]
    private static let short = [
        "st": "street", "rd": "road", "ave": "avenue", "av": "avenue", "ln": "lane", "dr": "drive", "pl": "place", "sq": "square",
        "cl": "close", "ct": "court", "cres": "crescent", "gdns": "gardens", "ter": "terrace", "terr": "terrace", "gr": "grove",
        "hwy": "highway", "pde": "parade",
    ]

    static func list(_ text: String) -> [String] {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
            .replacingOccurrences(of: "['’‘]", with: "", options: .regularExpression)
            .split { !$0.isLetter && !$0.isNumber }.map { short[String($0)] ?? String($0) }
    }

    /// Without the words that come and go in a name.
    static func name(_ text: String) -> Set<String> {
        let all = Set(list(text)), telling = all.subtracting(["the", "and"])
        return telling.isEmpty ? all : telling
    }
}
