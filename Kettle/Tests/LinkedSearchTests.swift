import Foundation
import Testing

// Every place and address here is made up.

private let pub = LinkedText("The Example Arms, 12 Example Rd, Reading RG1 1AA")

private func found(_ name: String, _ address: String, _ postcode: String? = nil, business: Bool = true) -> PlaceResult {
    PlaceResult(name: name, address: address, coordinate: Coordinate(latitude: 51.4, longitude: -0.9),
                parts: PlaceParts(business: business ? name : nil, postcode: postcode))
}
private let arms = found("Example Arms", "12 Example Road, Reading, RG1 1AA, England", "RG1 1AA")
private let elsewhere = found("The Example Arms", "3 Sample Street, Swindon, SN1 1AA, England", "SN1 1AA")
private let door = found("12 Example Road", "12 Example Road, Reading, RG1 1AA, England", "RG1 1AA", business: false)
private let neighbour = found("Sample Books", "14 Example Road, Reading, RG1 1AA, England", "RG1 1AA")

@Suite("A pasted link's name and address, kept apart")
struct LinkedTextTests {
    private func check(_ line: String, _ name: String?, _ address: String?, _ town: String?, _ postcode: String?) {
        let words = LinkedText(line)
        #expect(words.text == line)
        #expect([words.name, words.address, words.town, words.postcode] == [name, address, town, postcode], "\(line)")
    }

    @Test("Name, number, street, town and postcode in one line")
    func whole() {
        check("The Example Arms, 12 Example Rd, Reading RG1 1AA", "The Example Arms", "12 Example Rd, Reading RG1 1AA", "Reading", "RG1 1AA")
        check("The Example Arms, 12 Example Rd, Caversham, Reading rg11aa, UK", "The Example Arms", "12 Example Rd, Caversham, Reading rg11aa", "Reading", "RG1 1AA")
        check("Example Cafe, 1 Example Street, Reading, RG1 1AA, England", "Example Cafe", "1 Example Street, Reading, RG1 1AA", "Reading", "RG1 1AA")
        #expect(pub.street == "12 Example Rd")
    }

    @Test("Names with commas, numbers or street words in them")
    func names() {
        check("Smith, Jones, and Co, 12 Example Rd, Reading RG1 1AA", "Smith, Jones, and Co", "12 Example Rd, Reading RG1 1AA", "Reading", "RG1 1AA")
        check("7 Example Burger, 60 Sample St, Reading", "7 Example Burger", "60 Sample St, Reading", "Reading", nil)
        check("The Old Road, 5 Sample Quay, Reading RG1 1AA", "The Old Road", "5 Sample Quay, Reading RG1 1AA", "Reading", "RG1 1AA")
        check("Example Dental, Unit 4, 12 Example Rd, Reading", "Example Dental", "Unit 4, 12 Example Rd, Reading", "Reading", nil)
        check("Smith, Jones & Co", "Smith, Jones & Co", nil, "Jones & Co", nil)
    }

    @Test("Parts missing")
    func missing() {
        check("12 Example Rd, Reading RG1 1AA", nil, "12 Example Rd, Reading RG1 1AA", "Reading", "RG1 1AA")
        check("12A Example Rd, Reading", nil, "12A Example Rd, Reading", "Reading", nil)
        check("Example Arms, High Street, Reading", "Example Arms", "High Street, Reading", "Reading", nil)
        check("Example Arms, 12 Example Rd, RG1 1AA", "Example Arms", "12 Example Rd, RG1 1AA", nil, "RG1 1AA")
        check("Example Arms, 12 Example Rd", "Example Arms", "12 Example Rd", nil, nil)
        check("Example Arms, Reading RG1 1AA", "Example Arms", "Reading RG1 1AA", "Reading", "RG1 1AA")
        check("Example Arms RG1 1AA", "Example Arms", "RG1 1AA", nil, "RG1 1AA")
        check("RG1 1AA", nil, "RG1 1AA", nil, "RG1 1AA")
        check("Example Arms", "Example Arms", nil, nil, nil)
        check("Example Arms, Reading", "Example Arms, Reading", nil, "Reading", nil)
        check("", nil, nil, nil, nil)
    }

    @Test("Told apart by the link")
    func given() {
        let words = LinkedText(name: "12 Bridge Street, Upstairs", address: "1 Example Street, Reading, RG1 1AA, England")
        #expect(words.name == "12 Bridge Street, Upstairs")
        #expect([words.street, words.town, words.postcode] == ["1 Example Street", "Reading", "RG1 1AA"])
        #expect(words.text == "12 Bridge Street, Upstairs, 1 Example Street, Reading, RG1 1AA, England")
        #expect(LinkedText(name: nil, address: "1 Example Street, Reading") == LinkedText("1 Example Street, Reading"))
        // From a short link, as Google sends it.
        #expect(MapLink.read(URL(string: "https://maps.google.com/?q=The+Example+Arms,+12+Example+Rd,+Reading+RG1+1AA&ftid=0x1:0x2")!) == .search(pub))
    }
}

@Suite("Searching for a pasted link's place") @MainActor
struct LinkedSearchTests {
    /// Runs it against made-up answers, by search text. Anything else finds nothing.
    private func run(_ link: LinkedText, _ answers: [String: SearchAnswer]) async -> (LinkedSearch.Outcome?, [String]) {
        var asked: [String] = []
        let outcome = await LinkedSearch.run(link) { text in
            asked.append(text)
            return answers[text] ?? .found([])
        }
        return (outcome, asked)
    }

    private let order = ["The Example Arms, 12 Example Rd, Reading RG1 1AA", "The Example Arms, RG1 1AA", "The Example Arms, Reading", "12 Example Rd, Reading RG1 1AA"]

    @Test("The full text, name and postcode, name and town, then the address: never the same twice")
    func searches() {
        #expect(LinkedSearch.searches(for: pub) == order)
        #expect(LinkedSearch.searches(for: LinkedText("12 Example Rd, Reading RG1 1AA")) == ["12 Example Rd, Reading RG1 1AA"])
        #expect(LinkedSearch.searches(for: LinkedText("Example Arms, 12 Example Rd, Reading")) == ["Example Arms, 12 Example Rd, Reading", "Example Arms, Reading", "12 Example Rd, Reading"])
        #expect(LinkedSearch.searches(for: LinkedText("Example Arms, 12 Example Rd, RG1 1AA")) == ["Example Arms, 12 Example Rd, RG1 1AA", "Example Arms, RG1 1AA", "12 Example Rd, RG1 1AA"])
        #expect(LinkedSearch.searches(for: LinkedText("Example Arms RG1 1AA")) == ["Example Arms RG1 1AA", "RG1 1AA"])
        #expect(LinkedSearch.searches(for: LinkedText("Example Arms, Reading")) == ["Example Arms, Reading"])
        #expect(LinkedSearch.searches(for: LinkedText("")) == [])
    }

    @Test("Stops at the first that finds the place")
    func stops() async {
        for (count, text) in order.dropLast().enumerated() {
            let (outcome, asked) = await run(pub, [text: .found([arms])])
            #expect(outcome == .init(places: [arms]))
            #expect(asked == Array(order[...count]))
        }
    }

    @Test("A same-named place elsewhere isn't enough to stop, and isn't shown first")
    func sameName() async {
        let (outcome, asked) = await run(pub, [order[0]: .found([elsewhere]), order[2]: .found([elsewhere, arms])])
        #expect(asked == Array(order[...2]))
        #expect(outcome == .init(places: [arms, elsewhere]))
        #expect(LinkedSearch.ranked([neighbour, elsewhere, door, arms], for: pub) == [arms, door, neighbour, elsewhere])
        let sameTown = found("Example Arms", "9 Sample Street, Reading, RG4 7ZZ, England", "RG4 7ZZ")
        #expect(LinkedSearch.match(sameTown, pub) == .other)
        #expect(LinkedSearch.ranked([elsewhere, sameTown], for: pub) == [sameTown, elsewhere])
    }

    @Test("Only the address found: shown as the address, and said so")
    func addressOnly() async {
        let (outcome, asked) = await run(pub, [order[0]: .found([door]), order[3]: .found([door])])
        #expect(asked == order) // the place itself was looked for first
        #expect(outcome?.places == [door])
        #expect(outcome?.places.first?.isNamed == false)
        #expect(outcome?.note == "Couldn't find “The Example Arms” there, only its address.")
        // The shop next door is neither.
        #expect(LinkedSearch.match(neighbour, pub) == .other)
        #expect(await run(pub, [order[1]: .found([neighbour])]).0?.note == "None of these is an exact match, so check the address.")
    }

    @Test("A result with neither the name nor the area is left out")
    func unrelated() async {
        let airport = found("Sample Airport", "Sample Avenue, Exampleville, Brazil")
        #expect(await run(pub, [order[0]: .found([airport])]) == (.init(), order))
        #expect(await run(pub, [order[0]: .found([airport, door])]).0?.places == [door])
        #expect(await run(LinkedText("Sample"), ["Sample": .found([airport])]).0?.places == [airport]) // nothing to say where
    }

    @Test("What counts as the place")
    func matches() {
        func match(_ place: PlaceResult, _ line: String) -> LinkedSearch.Match { LinkedSearch.match(place, LinkedText(line)) }
        // Google's and Apple's names and postcodes differ a little.
        #expect(match(arms, "Example Arms Pub & Kitchen, 12 Example Rd, Reading RG1 1AB") == .place)
        #expect(match(found("Café Example", "1 Example Street, Reading"), "Cafe Example, 1 Example St, Reading") == .place)
        #expect(match(found("Example Arms Lane", "Example Arms Lane, Reading, RG1 1AA", "RG1 1AA", business: false), "Example Arms, 12 Example Rd, Reading RG1 1AA") == .other)
        // The street without the number is somewhere along it.
        #expect(match(found("Example Road", "Example Road, Reading", business: false), "Example Arms, 12 Example Rd, Reading") == .other)
        // "Reading Road" isn't in Reading.
        #expect(match(found("Example Arms", "3 Reading Road, Swindon"), "Example Arms, 12 Example Rd, Reading") == .other)
        #expect(match(door, "12 Example Rd, Reading RG1 1AA") == .address)
        #expect(match(arms, "Example Arms, Reading") == .place)
        #expect(match(elsewhere, "Example Arms") == .place) // nothing to say where
    }

    @Test("An address alone needs one search, and no note")
    func noName() async {
        let line = "12 Example Rd, Reading RG1 1AA"
        let (outcome, asked) = await run(LinkedText(line), [line: .found([door])])
        #expect(outcome == .init(places: [door]))
        #expect(asked == [line])
    }

    @Test("Nothing found isn't a failure; a failure stops, and keeps what was found")
    func failure() async {
        #expect(await run(pub, [:]) == (.init(), order))
        #expect(await run(pub, [order[0]: .failed]) == (.init(failed: true), [order[0]]))
        let (outcome, asked) = await run(pub, [order[0]: .found([door]), order[1]: .failed])
        #expect(asked == Array(order[...1]))
        #expect(outcome?.places == [door])
        #expect(outcome?.failed == true)
    }

    @Test("Edited meanwhile: no more searches, and the answer under way is dropped")
    func cancelled() async {
        var asked: [String] = []
        var answer: CheckedContinuation<SearchAnswer, Never>?
        let task = Task {
            await LinkedSearch.run(pub) { text in
                asked.append(text)
                return await withCheckedContinuation { answer = $0 }
            }
        }
        while answer == nil { await Task.yield() }
        task.cancel()
        answer?.resume(returning: .found([arms]))
        #expect(await task.value == nil)
        #expect(asked == [order[0]])
    }

    @Test("Never suggests adding a town or postcode that's there")
    func messages() {
        for text in [pub.text, "Example Arms, Reading", "Example Arms RG1 1AA", "rg11aa"] { #expect(!SearchMessage.nothingFound(for: text).contains("adding")) }
        for text in ["Example Arms", "12 Example Rd"] { #expect(SearchMessage.nothingFound(for: text).contains("Try adding the town or postcode")) }
        #expect(SearchMessage.failed.contains("try again"))
    }
}
