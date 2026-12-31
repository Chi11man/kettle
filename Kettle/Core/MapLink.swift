import Foundation

/// Reads a link copied from Google Maps or Apple Maps. Everything the app knows about their formats is in this file. Neither
/// is a fixed standard: Apple documents its own (developer.apple.com, "Unified map URLs"), Google only its `api=1` links,
/// and the rest is what their apps produce. So a point is used only where it's clearly the place's own, and anything not
/// recognised is `unreadable` rather than guessed at. Nothing here goes online: see MapLinkFollower.
enum MapLink {
    enum Reading: Equatable, Sendable {
        case place(LinkedPlace)
        /// A name or address with no point that can be relied on: for LinkedSearch, and the person to choose.
        case search(LinkedText)
        /// Apple's own id for a place, which MapKit can look up.
        case applePlace(id: String)
        /// It says nothing itself: where it redirects to does.
        case short(URL)
        case unreadable
    }

    struct LinkedPlace: Equatable, Sendable {
        var name: String?
        var address: String?
        var coordinate: Coordinate
    }

    /// The first Google Maps or Apple Maps link in some text.
    static func find(in text: String) -> URL? {
        guard let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else { return nil }
        let text = String(text.prefix(5000))
        return detector.matches(in: text, range: NSRange(text.startIndex..., in: text)).lazy.compactMap(\.url).compactMap(accepted).first
    }

    /// The link over HTTPS, if it's to one of the hosts below. nil: it's never opened or read.
    static func accepted(_ url: URL) -> URL? {
        guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: true), ["http", "https"].contains(parts.scheme?.lowercased()),
              parts.user == nil, parts.password == nil, parts.port == nil, site(parts) != nil else { return nil }
        parts.scheme = "https"
        return parts.url
    }

    static func read(_ url: URL) -> Reading {
        guard let url = accepted(url), let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return .unreadable }
        switch site(parts) {
        case .short: return .short(url)
        case .google: return google(parts)
        case .apple: return apple(parts)
        case nil: return .unreadable
        }
    }

    // MARK: Hosts

    private enum Site { case google, apple, short }

    private static func site(_ parts: URLComponents) -> Site? {
        let path = parts.path
        switch parts.host?.lowercased() {
        case "maps.app.goo.gl", "maps.apple": return path.count > 1 ? .short : nil
        case "maps.apple.com": return path.hasPrefix("/p/") ? .short : .apple
        case "maps.google.com", "maps.google.co.uk": return .google
        case "google.com", "www.google.com", "google.co.uk", "www.google.co.uk":
            return path == "/maps" || path.hasPrefix("/maps/") ? .google : nil
        default: return nil
        }
    }

    // MARK: Google

    private static func google(_ parts: URLComponents) -> Reading {
        // Split before decoding, so that a "/" in a name stays in it. "dir//Home": from here to Home.
        var path = parts.percentEncodedPath.split(separator: "/", omittingEmptySubsequences: false).dropFirst().map(String.init)
        if path.first == "maps" { path.removeFirst() }
        let kind = path.first ?? ""
        let rest = Array(path.dropFirst())
        let query = Query(parts)

        switch kind {
        case "dir":
            if let destination = query["destination"] { return read(destination) }
            return googleDirections(rest)
        case "place":
            // "…!8m2!3d<latitude>!4d<longitude>" is the place's own point. After "@" is only the middle of the map.
            let points = pairs("!8m2!3d(\(number))!4d(\(number))", in: rest.dropFirst().joined(separator: "/"))
            let name = rest.first.flatMap { decoded($0) }
            if points.count == 1, let point = coordinate(latitude: points[0].0, longitude: points[0].1) {
                return .place(labelled(name, at: point))
            }
            return name.map(read) ?? .unreadable
        case "search":
            if let text = query["query"] ?? query["q"] ?? rest.first.flatMap({ $0.hasPrefix("@") ? nil : decoded($0) }) { return read(text) }
            return .unreadable
        case "":
            // "ll" is the middle of the map here, so it's never used.
            if let text = query["daddr"] ?? query["q"] ?? query["query"] { return read(text) }
            return .unreadable
        default: // "@51.4,-0.9,15z" (a map with no place), Street View, lists, …
            return .unreadable
        }
    }

    /// "<start>/<stop>/<destination>/@…/data=…", where an empty one is "Your location".
    private static func googleDirections(_ path: [String]) -> Reading {
        let end = path.firstIndex { $0.hasPrefix("@") || $0.hasPrefix("data=") || $0.hasPrefix("am=") }
        var stops = Array(path[..<(end ?? path.count)])
        if end == nil, stops.count > 1, stops.last == "" { stops.removeLast() } // only a slash at the end
        guard stops.count > 1, let last = stops.last, let destination = decoded(last) else { return .unreadable }
        if let point = coordinate(destination) { return .place(LinkedPlace(coordinate: point)) }
        // Each named stop has "!2m2!1d<longitude>!2d<latitude>", in order. One missing, and there's no saying whose is whose.
        let points = pairs("!2m2!1d(\(number))!2d(\(number))", in: end.map { path[$0...].joined(separator: "/") } ?? "")
        let named = stops.filter { !$0.isEmpty }
        if points.count == named.count, let own = points.last, let point = coordinate(latitude: own.1, longitude: own.0) {
            return .place(labelled(destination, at: point))
        }
        return read(destination)
    }

    // MARK: Apple

    private static func apple(_ parts: URLComponents) -> Reading {
        // Any other path is a view of the map ("/frame", "/look-around") or something else, such as a guide.
        guard ["", "/", "/maps", "/place", "/search", "/directions"].contains(parts.path) else { return .unreadable }
        let query = Query(parts)
        if let destination = query["destination"] ?? query["daddr"] {
            if coordinate(destination) == nil, let id = query["destination-place-id"] { return .applePlace(id: id) }
            return read(destination)
        }
        guard parts.path != "/directions" else { return .unreadable }
        let name = query["name"] ?? query["q"]
        let address = query["address"]
        // Older links: "ll" is the place's own point only with a "q" or an address to label it. "center" and "sll" never are.
        let point = query["coordinate"] ?? (name != nil || address != nil ? query["ll"] : nil)
        if parts.path != "/search", let point = point.flatMap(coordinate) {
            return .place(LinkedPlace(name: name.flatMap(realName), address: address, coordinate: point))
        }
        if let id = query["place-id"] { return .applePlace(id: id) }
        if let name = name.flatMap(realName), let address { return .search(LinkedText(name: name, address: address)) }
        if let words = name.flatMap(realName) ?? address { return read(words) }
        return query["query"].map(read) ?? .unreadable
    }

    // MARK: Pieces

    /// What someone could have typed: a point, or something to search for.
    private static func read(_ text: String) -> Reading {
        let text = text.hasPrefix("loc:") ? String(text.dropFirst(4)) : text
        if let point = coordinate(text) { return .place(LinkedPlace(coordinate: point)) }
        return realName(text).map { .search(LinkedText($0)) } ?? .unreadable
    }

    /// Google may give the address after the name, or in place of one.
    private static func labelled(_ line: String?, at point: Coordinate) -> LinkedPlace {
        guard let line = line.flatMap(realName) else { return LinkedPlace(coordinate: point) }
        let words = LinkedText(line)
        return LinkedPlace(name: words.name, address: words.address, coordinate: point)
    }

    private struct Query {
        private var values: [String: String] = [:]

        init(_ parts: URLComponents) {
            for item in (parts.percentEncodedQuery ?? "").split(separator: "&") {
                let pair = item.split(separator: "=", maxSplits: 1).map(String.init)
                guard pair.count == 2, values[pair[0]] == nil, let value = decoded(pair[1]) else { continue }
                values[pair[0]] = value
            }
        }
        subscript(_ key: String) -> String? { values[key] }
    }

    /// nil: nothing there, or nothing a person could have written.
    private static func decoded(_ text: String) -> String? {
        guard let text = text.replacingOccurrences(of: "+", with: " ").removingPercentEncoding else { return nil }
        let clean = text.components(separatedBy: .controlCharacters).joined(separator: " ")
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return clean.isEmpty ? nil : String(clean.prefix(200))
    }

    /// nil for what the apps call a point with no name, such as "Dropped pin" or "51°27'20.0"N 0°58'10.0"W".
    private static func realName(_ text: String) -> String? {
        let isPoint = coordinate(text) != nil || text.range(of: "^[0-9]{1,3}°", options: .regularExpression) != nil
        let unnamed = ["dropped pin", "marked location", "my location", "current location", "your location", "pinned location"]
        return isPoint || unnamed.contains(text.lowercased()) || !text.contains(where: \.isLetter) ? nil : text
    }

    private static let number = "-?[0-9]{1,3}\\.[0-9]+"

    /// "51.45,-0.97" and nothing else. Whole numbers aren't a place.
    private static func coordinate(_ text: String) -> Coordinate? {
        let found = pairs("^\\s*(\(number))\\s*,\\s*(\(number))\\s*$", in: text)
        return found.first.flatMap { coordinate(latitude: $0.0, longitude: $0.1) }
    }

    private static func coordinate(latitude: Double, longitude: Double) -> Coordinate? {
        guard abs(latitude) <= 90, abs(longitude) <= 180, latitude != 0 || longitude != 0 else { return nil }
        return Coordinate(latitude: latitude, longitude: longitude)
    }

    private static func pairs(_ pattern: String, in text: String) -> [(Double, Double)] {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return [] }
        let text = text.replacingOccurrences(of: "%21", with: "!")
        return regex.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap { match in
            guard let a = Range(match.range(at: 1), in: text).flatMap({ Double(text[$0]) }),
                  let b = Range(match.range(at: 2), in: text).flatMap({ Double(text[$0]) }) else { return nil }
            return (a, b)
        }
    }
}
