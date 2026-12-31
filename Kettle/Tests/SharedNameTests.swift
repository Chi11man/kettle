import Foundation
import Testing

@Suite("What the others are told about a place that isn't saved")
struct SharedNameTests {
    func suggest(_ parts: PlaceParts) -> String { SharedName.suggestion(for: parts) }

    @Test("A home is its street, without the number")
    func home() {
        #expect(suggest(PlaceParts(street: "Example Street", houseNumber: "12", area: "Reading", postcode: "RG1 1AA")) == "Example Street")
    }

    @Test("Numbers and postcodes that got into the street go too", arguments: [
        "12 Example Street", "12a Example Street", "12-14 Example Street", "12 – 14 Example Street", "Flat 3, 12 Example Street",
        "Flat B, Example Street", "Example Street 12", "Example Street, RG1 1AA", "12 Example Street RG11AA", "Example Street rg1", "No. 12 Example Street",
    ])
    func dirtyStreet(street: String) {
        #expect(suggest(PlaceParts(street: street, houseNumber: "12", postcode: "RG1 1AA")) == "Example Street")
    }

    @Test("A street's own number stays", arguments: ["1st Avenue", "42nd Street", "A4 Bath Road"])
    func numberedStreets(street: String) {
        #expect(suggest(PlaceParts(street: street, houseNumber: "7")) == street)
    }

    @Test("A business or station is its name, unless that's its address")
    func business() {
        #expect(suggest(PlaceParts(business: "Studio 54", street: "Example Street", houseNumber: "54")) == "Studio 54")
        #expect(suggest(PlaceParts(business: "Reading Station", street: "Station Hill")) == "Reading Station")
        #expect(suggest(PlaceParts(business: "12 Example Street", street: "Example Street", houseNumber: "12")) == "Example Street")
        #expect(suggest(PlaceParts(business: "Cafe RG1 1AA", street: "Example Street", postcode: "RG1 1AA")) == "Cafe")
    }

    @Test("No street: the area. A postcode search with neither: Destination")
    func area() {
        #expect(suggest(PlaceParts(area: "Caversham", postcode: "RG4 5AA")) == "Caversham")
        #expect(suggest(PlaceParts(area: "RG4 5AA", postcode: "RG4 5AA")) == "Destination")
        #expect(suggest(PlaceParts(street: "12", houseNumber: "12", postcode: "RG4 5AA")) == "Destination")
        #expect(SharedName.suggestion(for: nil) == "Destination")
    }

    @Test("What's typed is what's sent, cut to fit; nothing typed is Destination")
    func sent() {
        #expect(SharedName.toSend(" Gran's ") == "Gran's")
        #expect(SharedName.toSend("  ") == "Destination")
        #expect(SharedName.toSend(String(repeating: "a", count: 50)).count == DisplayName.maxLength)
    }

    @Test("The request carries that text and nothing else about the place")
    func request() async throws {
        let worker = FakeWorker(status: 500, body: "{}")
        _ = try? await worker.api().sendTrip(.start(groupIds: ["h_1"]), destinationName: SharedName.toSend("Example Street"),
                                             mode: .drive, window: ArrivalWindow(etaEarly: 60, etaLate: 120))
        let body = try #require(await worker.last.httpBody)
        let sent = try #require(try JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(Set(sent.keys) == ["destinationName", "mode", "etaEarly", "etaLate", "start", "groupIds"])
        #expect(sent["destinationName"] as? String == "Example Street")
    }

    @Test("A copied link's name counts as a business only if Apple Maps lists one called that right there")
    func linkedBusiness() {
        let nearby = ["Example & Sons", "Reading Café"]
        #expect(PlaceParts.business(named: "example and sons", among: nearby) == "Example & Sons")
        #expect(PlaceParts.business(named: "Reading Cafe, 12 Example Street, Reading", among: nearby) == "Reading Café")
        #expect(PlaceParts.business(named: "Rose Cottage", among: nearby) == nil)
        #expect(PlaceParts.business(named: "12 Example Street", among: nearby) == nil)
        #expect(PlaceParts.business(named: "Reading Cafeteria", among: nearby) == nil)
        #expect(PlaceParts.business(named: nil, among: nearby) == nil)
        #expect(PlaceParts.business(named: "Rose Cottage", among: ["", "★"]) == nil)
    }
}
