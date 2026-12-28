import Foundation
import Testing

@Suite("Window maths")
struct TripMathTests {
    @Test("Road windows match the shared fixtures", arguments: TripMathFixtures.shared.road.map { $0.name })
    func road(name: String) {
        let f = TripMathFixtures.shared.road.first { $0.name == name }!
        #expect(TripMath.roadWindow(mode: f.mode, eta: f.eta, remainingSeconds: f.remaining) == ArrivalWindow(etaEarly: f.etaEarly, etaLate: f.etaLate))
    }

    @Test("Train windows match the shared fixtures", arguments: TripMathFixtures.shared.train.map { $0.name })
    func train(name: String) {
        let f = TripMathFixtures.shared.train.first { $0.name == name }!
        let window = TripMath.trainWindow(expectedArrival: f.expectedArrival, lastLegSeconds: f.lastLeg, cancelled: f.cancelled)
        if let early = f.etaEarly, let late = f.etaLate {
            #expect(window == ArrivalWindow(etaEarly: early, etaLate: late))
        } else {
            #expect(window == nil)
        }
    }

    @Test("A trip's hard end matches the shared fixtures", arguments: TripMathFixtures.shared.expiry.map { $0.name })
    func expiry(name: String) throws {
        let f = try #require(TripMathFixtures.shared.expiry.first { $0.name == name })
        #expect(TripMath.expiry(capAt: f.capAt, etaLate: f.etaLate, extendedUntil: f.extendedUntil) == f.expires)
    }

    @Test("A trip's safety cap matches the shared fixtures", arguments: TripMathFixtures.shared.cap.map { $0.name })
    func cap(name: String) throws {
        let f = try #require(TripMathFixtures.shared.cap.first { $0.name == name })
        #expect(TripMath.cap(mode: f.mode, leftAt: f.leftAt, firstEta: f.firstEta) == f.cap)
    }

    @Test("The middle of a window matches the shared fixtures")
    func middle() {
        for f in TripMathFixtures.shared.middle {
            #expect(TripMath.middle(etaEarly: f.etaEarly, etaLate: f.etaLate) == f.middle, "\(f.name)")
        }
        #expect(TripMath.middle(etaEarly: nil, etaLate: 1) == nil)
    }

    @Test("Windows are formatted in London time", arguments: TripMathFixtures.shared.format.map { $0.name })
    func format(name: String) {
        let f = TripMathFixtures.shared.format.first { $0.name == name }!
        #expect(TripMath.formatWindow(etaEarly: f.etaEarly, etaLate: f.etaLate) == f.window)
    }

    @Test func fixturesAreNotEmpty() {
        #expect(TripMathFixtures.shared.road.count >= 7)
        #expect(TripMathFixtures.shared.train.count >= 4)
        #expect(TripMathFixtures.shared.format.count >= 3)
    }

    @Test func roundsToWholeMinutes() {
        #expect(TripMath.floorMin(119) == 60)
        #expect(TripMath.ceilMin(61) == 120)
        #expect(TripMath.floorMin(120) == 120)
        #expect(TripMath.ceilMin(120) == 120)
    }

    @Test("The window narrows as the journey goes on")
    func narrows() {
        let eta = 1_766_260_000.0
        let start = TripMath.roadWindow(mode: .drive, eta: eta, remainingSeconds: 3600)
        let later = TripMath.roadWindow(mode: .drive, eta: eta, remainingSeconds: 900)
        #expect(later.etaLate - later.etaEarly < start.etaLate - start.etaEarly)
    }

    @Test func missingEndGivesNoWindow() {
        #expect(TripMath.formatWindow(etaEarly: nil, etaLate: 1_766_260_000) == nil)
    }
}
