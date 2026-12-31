import Foundation
import Testing

// Every link here is made up.

private let spot = Coordinate(latitude: 51.46, longitude: -0.97)

private func read(_ link: String) -> MapLink.Reading { MapLink.read(URL(string: link)!) }
private func place(_ name: String? = nil, _ address: String? = nil) -> MapLink.Reading {
    .place(.init(name: name, address: address, coordinate: spot))
}

@Suite("Reading a link from Google Maps or Apple Maps")
struct MapLinkTests {
    @Test("Google: a place's own point, not the middle of the map")
    func googlePlace() {
        let data = "data=!3m1!4b1!4m6!3m5!1s0x1:0x2!8m2!3d51.46!4d-0.97!16s%2Fg%2F1"
        #expect(read("https://www.google.com/maps/place/Example+Cafe/@51.5,-0.9,17z/\(data)?entry=ttu") == place("Example Cafe"))
        #expect(read("https://google.co.uk/maps/place/Caf%C3%A9+%26+Bar/\(data)") == place("Café & Bar"))
        #expect(read("https://www.google.com/maps/place/A%2FB+Cafe/@51.5,-0.9,17z/\(data)") == place("A/B Cafe"))
        #expect(read("https://www.google.com/maps/place/51%C2%B027'36.0%22N+0%C2%B058'12.0%22W/@51.5,-0.9,17z/\(data)") == place())
        #expect(read("https://www.google.com/maps/place//\(data)") == place())
        #expect(read("https://www.google.com/maps/place/Example+Arms,+12+Example+Rd,+Reading+RG1+1AA/\(data)") == place("Example Arms", "12 Example Rd, Reading RG1 1AA"))
        #expect(read("https://www.google.com/maps/place/12+Example+Rd,+Reading+RG1+1AA/\(data)") == place(nil, "12 Example Rd, Reading RG1 1AA"))
        #expect(read("https://www.google.com/maps/place/Smith,+Jones+%26+Co/\(data)") == place("Smith, Jones & Co"))
    }

    @Test("Google: a name with only the middle of the map is searched for")
    func googleNameOnly() {
        #expect(read("https://www.google.com/maps/place/Example+Cafe/@51.5,-0.9,17z") == .search(LinkedText("Example Cafe")))
        #expect(read("https://www.google.com/maps/search/?api=1&query=Example+Cafe%2C+Reading&query_place_id=X") == .search(LinkedText("Example Cafe, Reading")))
        #expect(read("https://www.google.com/maps/search/example+cafe/@51.5,-0.9,17z") == .search(LinkedText("example cafe")))
        #expect(read("https://maps.google.com/?q=12+Example+Street,+Reading&ftid=0x1:0x2") == .search(LinkedText("12 Example Street, Reading")))
        // More than one place's point: no saying which.
        #expect(read("https://www.google.com/maps/place/Example/data=!8m2!3d51.46!4d-0.97!8m2!3d51.4!4d-0.9") == .search(LinkedText("Example")))
        // Another kind of point.
        #expect(read("https://www.google.com/maps/place/Example/data=!1m3!1d900!2d-0.97!3d51.46") == .search(LinkedText("Example")))
    }

    @Test("Google: a point given as the place", arguments: [
        "https://www.google.com/maps/search/?api=1&query=51.46%2C-0.97", "https://www.google.com/maps/search/51.46,+-0.97?entry=tts",
        "https://www.google.com/maps/place/51.46,-0.97", "https://maps.google.com/maps?q=51.46,-0.97&ll=51.5,-0.9", "https://www.google.com/maps?q=loc:51.46,-0.97",
    ])
    func googlePoint(link: String) { #expect(read(link) == place()) }

    @Test("A map, a view or a list, with no place in it", arguments: [
        "https://www.google.com/maps/@51.46,-0.97,15z", "https://www.google.com/maps/@?api=1&map_action=map&center=51.46,-0.97",
        "https://www.google.com/maps", "https://maps.google.com/?ll=51.46,-0.97&z=15", "https://maps.google.com/?cid=123",
        "https://www.google.com/maps/d/viewer?mid=1&ll=51.46,-0.97", "https://www.google.com/maps/search/@51.46,-0.97,15z",
        "https://maps.apple.com/?ll=51.46,-0.97", "https://maps.apple.com/frame?center=51.46,-0.97", "https://maps.apple.com/",
        "https://maps.apple.com/look-around?coordinate=51.46,-0.97", "https://maps.apple.com/guides?user=x",
        "https://maps.google.com/?q=0.0,0.0", "https://maps.google.com/?q=151.46,-0.97", "https://maps.google.com/?q=Dropped+pin",
    ])
    func viewOnly(link: String) { #expect(read(link) == .unreadable) }

    @Test("Google directions: where they end")
    func googleDirections() {
        let base = "https://www.google.com/maps/dir"
        let start = "!1m5!1m1!1s0x1:0x2!2m2!1d-0.9!2d51.4", end = "!1m5!1m1!1s0x3:0x4!2m2!1d-0.97!2d51.46"
        #expect(read("\(base)/Start+Road/Example+Cafe/@51.5,-0.9,12z/data=!3m1!4b1!4m14!4m13\(start)\(end)!3e0") == place("Example Cafe"))
        #expect(read("\(base)//Example+Cafe/@51.5,-0.9,12z/data=!4m9!4m8!1m0\(end)!3e0") == place("Example Cafe"))
        #expect(read("\(base)/51.4,-0.9/51.46,-0.97/") == place())
        #expect(read("\(base)/?api=1&origin=51.4,-0.9&destination=51.46,-0.97&travelmode=driving") == place())
        #expect(read("\(base)/?api=1&origin=Start&destination=Example+Cafe&waypoints=51.4,-0.9") == .search(LinkedText("Example Cafe")))
        #expect(read("https://maps.google.com/?saddr=51.4,-0.9&daddr=51.46,-0.97") == place())
        // Only the start has a point: it's never taken for the end's.
        #expect(read("\(base)/Start+Road/Example+Cafe/@51.5,-0.9,12z/data=!4m9!4m8\(start)!1m0!3e0") == .search(LinkedText("Example Cafe")))
        // To "Your location", or nowhere yet.
        #expect(read("\(base)/Start+Road//@51.5,-0.9,12z/data=!4m9\(start)!1m0") == .unreadable)
        #expect(read("\(base)/Start+Road/@51.5,-0.9,12z") == .unreadable)
        #expect(read("\(base)/") == .unreadable)
    }

    @Test("Apple: places, old links and new")
    func applePlace() {
        #expect(read("https://maps.apple.com/place?address=1%20Example%20Street,%20Reading&coordinate=51.46,-0.97&name=Example%20Cafe&place-id=I1") == place("Example Cafe", "1 Example Street, Reading"))
        #expect(read("https://maps.apple.com/?address=1%20Example%20Street&auid=1&ll=51.46,-0.97&q=Example%20Cafe") == place("Example Cafe", "1 Example Street"))
        #expect(read("https://maps.apple.com/place?coordinate=51.46,-0.97&name=Dropped%20Pin") == place())
        #expect(read("https://maps.apple.com/place?place-id=I1") == .applePlace(id: "I1"))
        #expect(read("https://maps.apple.com/?q=Example+Cafe&sll=51.46,-0.97") == .search(LinkedText("Example Cafe")))
        #expect(read("https://maps.apple.com/search?query=cafe&center=51.46,-0.97") == .search(LinkedText("cafe")))
        #expect(read("https://maps.apple.com/place?address=1%20Example%20Street&name=Example%20Cafe") == .search(LinkedText(name: "Example Cafe", address: "1 Example Street")))
    }

    @Test("Apple directions: where they end")
    func appleDirections() {
        #expect(read("https://maps.apple.com/directions?source=51.4,-0.9&waypoint=51.41,-0.91&destination=51.46,-0.97&mode=driving") == place())
        #expect(read("https://maps.apple.com/directions?destination=Example%20Cafe&destination-place-id=I2") == .applePlace(id: "I2"))
        #expect(read("https://maps.apple.com/?saddr=51.4,-0.9&daddr=1+Example+Street") == .search(LinkedText("1 Example Street")))
        #expect(read("https://maps.apple.com/directions?source=51.4,-0.9") == .unreadable)
    }

    @Test("Only the maps hosts, and always HTTPS", arguments: [
        "https://example.com/maps/place/X/data=!8m2!3d51.46!4d-0.97", "https://www.google.com/search?q=51.46,-0.97", "https://www.google.com/mapsx?q=1",
        "https://google.com.example.com/maps?q=51.46,-0.97", "https://www.google.com@example.com/maps?q=51.46,-0.97", "https://x:y@www.google.com/maps?q=51.46,-0.97",
        "https://www.google.com:8443/maps?q=51.46,-0.97", "https://consent.google.com/ml?continue=https://www.google.com/maps?q=51.46,-0.97",
        "https://accounts.google.com/ServiceLogin", "ftp://maps.google.com/?q=51.46,-0.97", "https://maps.app.goo.gl/", "https://goo.gl/abc",
    ])
    func refused(link: String) {
        #expect(MapLink.accepted(URL(string: link)!) == nil)
        #expect(read(link) == .unreadable)
    }

    @Test("Finds the link with text around it")
    func inText() {
        #expect(MapLink.find(in: "Example Cafe\nMeet here: https://maps.app.goo.gl/abc123?g_st=ic. See you!")?.absoluteString == "https://maps.app.goo.gl/abc123?g_st=ic")
        #expect(MapLink.find(in: "https://example.com/a then http://maps.apple.com/?q=X&ll=51.46,-0.97")?.absoluteString == "https://maps.apple.com/?q=X&ll=51.46,-0.97")
        #expect(MapLink.find(in: "(https://maps.apple/p/abc)")?.absoluteString == "https://maps.apple/p/abc")
        let long = "https://www.google.com/maps/place/Example+Cafe/@51.5,-0.9,17z/data=!3m1!4b1!4m6!3m5!1s0x1:0x2!8m2!3d51.46!4d-0.97!16s%2Fg%2F1?entry=ttu"
        #expect(MapLink.find(in: "Look: \(long) ok").map(MapLink.read) == place("Example Cafe"))
        for none in ["", "see you at 6", "https://example.com", "Example Cafe, Reading"] { #expect(MapLink.find(in: none) == nil) }
    }
}

@Suite("Following a short link")
struct MapLinkFollowerTests {
    /// Answers from a list, and remembers what was asked.
    private actor Web {
        let redirects: [String: String]
        private(set) var asked: [String] = []
        init(_ redirects: [String: String]) { self.redirects = redirects }
        func answer(_ url: URL) -> String? { asked.append(url.absoluteString); return redirects[url.absoluteString] }
    }

    private func follow(_ text: String, _ redirects: [String: String]) async -> (MapLink.Reading, [String]) {
        let web = Web(redirects)
        let reading = await MapLinkFollower(hop: { await web.answer($0) }).read(text)
        return (reading, await web.asked)
    }

    private let google = "https://maps.app.goo.gl/abc", apple = "https://maps.apple/p/abc"

    @Test("Asks only where the short link goes, never for the page there")
    func short() async {
        let full = "https://www.google.com/maps/place/Example+Cafe/@51.5,-0.9,17z/data=!8m2!3d51.46!4d-0.97"
        #expect(await follow("Here: \(google)", [google: full]) == (place("Example Cafe"), [google]))
        #expect(await follow(google, [google: "https://maps.google.com?q=Example+Cafe,+Reading&ftid=0x1:0x2"]) == (.search(LinkedText("Example Cafe, Reading")), [google]))
        #expect(await follow(apple, [apple: "https://maps.apple.com/place?coordinate=51.46,-0.97&name=Example"]) == (place("Example"), [apple]))
        #expect(await follow(apple, [apple: "/p/def", "https://maps.apple/p/def": "http://maps.apple.com/?daddr=51.46,-0.97"]) == (place(), [apple, "https://maps.apple/p/def"]))
    }

    @Test("A full link never goes online")
    func full() async {
        #expect(await follow("https://www.google.com/maps/@51.46,-0.97,15z", [:]) == (.unreadable, []))
        #expect(await follow("https://maps.google.com/?q=Example+Cafe", [:]) == (.search(LinkedText("Example Cafe")), []))
        #expect(await follow("no link here", [:]) == (.unreadable, []))
        #expect(await follow("https://example.com/maps", [:]) == (.unreadable, []))
    }

    @Test("Stops at a consent or sign-in page, or any other host", arguments: [
        "https://consent.google.com/ml?continue=https://www.google.com/maps?q%3D51.46,-0.97", "https://accounts.google.com/ServiceLogin?continue=x",
        "https://example.com/maps?q=51.46,-0.97", "https://www.google.com@example.com/maps", "file:///etc/hosts", "",
    ])
    func stops(location: String) async {
        #expect(await follow(google, [google: location]) == (.unreadable, [google]))
    }

    @Test("Gives up after 3 redirects")
    func loop() async {
        #expect(await follow(google, [google: google]) == (.unreadable, [google, google, google]))
    }

    @Test("Gives up on a timeout, or a link that doesn't redirect")
    func timeout() async {
        #expect(await MapLinkFollower(hop: { _ in throw URLError(.timedOut) }).read(google) == .unreadable)
        #expect(await follow(google, [:]) == (.unreadable, [google]))
    }
}
