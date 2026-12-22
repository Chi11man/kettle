import Foundation
import Testing

@Suite("Data model")
struct ModelTests {
    let alex = Member(id: "m-alex", displayName: "Alex")
    let sam = Member(id: "m-sam", displayName: "Sam")
    let robin = Member(id: "m-robin", displayName: "Robin")

    func trip(household: String = "h1", traveller: String = "m-alex") -> Trip {
        Trip(id: "t1", householdId: household, travellerId: traveller, destinationName: "Home", mode: .drive,
             train: nil, state: .enRoute, leftAt: 1_766_253_100, updatedAt: 1_766_254_980,
             travelSeconds: 1440, etaEarly: 1_766_255_400, etaLate: 1_766_255_700)
    }

    @Test func tripsGoToEveryoneElseInTheHousehold() {
        let home = Household(id: "h1", name: "Home", members: [alex, sam, robin])
        #expect(home.recipients(of: trip()).map(\.id) == ["m-sam", "m-robin"])
    }

    @Test func householdsAreKeptApart() {
        let other = Household(id: "h2", name: "Other", members: [alex, sam])
        #expect(other.recipients(of: trip(household: "h1")).isEmpty)
    }

    @Test func aStrangersTripGoesNowhere() {
        let home = Household(id: "h1", name: "Home", members: [alex, sam])
        #expect(home.recipients(of: trip(traveller: "m-robin")).isEmpty)
    }

    @Test func aSoloHouseholdHasNoRecipients() {
        let solo = Household(id: "h1", name: "Solo", members: [alex])
        #expect(solo.recipients(of: trip()).isEmpty)
    }

    @Test("Trips use Unix seconds in JSON, not Date")
    func tripJSONUsesUnixSeconds() throws {
        let json = """
        {"id":"t1","householdId":"h1","travellerId":"m-sam","destinationName":"Home","mode":"train",
         "train":{"serviceId":"W12345","runDate":"2026-12-20","fromCrs":"PAD","toCrs":"RDG",
                  "fromName":"London Paddington","toName":"Reading","departure":1766253120,
                  "lastLegSeconds":600,"lastLegMode":"walk","expectedArrival":1766255220,"status":"late"},
         "state":"enRoute","leftAt":1766253100,"updatedAt":1766254980,"travelSeconds":1440,
         "etaEarly":1766255400,"etaLate":1766255700}
        """
        let decoded = try JSONDecoder().decode(Trip.self, from: Data(json.utf8))
        #expect(decoded.leftAt == 1_766_253_100)
        #expect(decoded.train?.status == .late)
        #expect(decoded.train?.scheduledArrival == nil)
        #expect(decoded.window == "18:30–18:35")

        let again = try JSONDecoder().decode(Trip.self, from: JSONEncoder().encode(decoded))
        #expect(again == decoded)
    }

    @Test func destinationNamesAreShortDisplayNames() {
        #expect(Trip.isValidDestinationName("Home"))
        #expect(!Trip.isValidDestinationName("   "))
        #expect(!Trip.isValidDestinationName(String(repeating: "x", count: 31)))
        #expect(Trip.isValidDestinationName(String(repeating: "x", count: 30)))
    }
}
