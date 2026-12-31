import Foundation
import Testing

@Suite("Arrival: small radius per mode, accurate fixes, settled, and MapKit agrees")
struct ArrivalTests {
    let t0 = 1_766_253_600.0
    let home = Coordinate(latitude: 51.4500, longitude: -0.9700)

    func north(_ metres: Double) -> Coordinate {
        Coordinate(latitude: home.latitude + metres / 111_195, longitude: home.longitude)
    }

    func east(_ metres: Double) -> Coordinate {
        Coordinate(latitude: home.latitude,
                   longitude: home.longitude + metres / (111_195 * cos(home.latitude * .pi / 180)))
    }

    func fix(_ at: Coordinate, accuracy: Double = 8, after seconds: Double) -> LocationFix {
        LocationFix(coordinate: at, accuracy: accuracy, time: t0 + seconds)
    }

    /// Runs fixes through the check the way TripController does, with `mapKit` standing in for the time left.
    /// Returns the time of the fix that ended the trip, or nil if it never did.
    func arrivedAt(_ mode: TravelMode, _ fixes: [LocationFix], mapKit: (Coordinate) -> Double?) -> Double? {
        var check = ArrivalCheck(destination: home, mode: mode)
        for fix in fixes {
            if case .askETA(let from) = check.observe(fix), ArrivalRules.etaConfirms(mapKit(from)) {
                return fix.time - t0
            }
        }
        return nil
    }

    /// One fix a second at `place`, for `seconds`, from `start`.
    func standing(at place: Coordinate, from start: Double, for seconds: Int, accuracy: Double = 8) -> [LocationFix] {
        (0..<seconds).map { fix(place, accuracy: accuracy, after: start + Double($0)) }
    }

    @Test("The radius depends on the mode")
    func radiusPerMode() {
        #expect(ArrivalRules.radius(for: .walk) == 40)
        #expect(ArrivalRules.radius(for: .drive) == 80)
        #expect(ArrivalRules.radius(for: .cycle) == 50)
        #expect(ArrivalRules.radius(for: .transit) == 60)
        let fiftyAway = standing(at: north(50), from: 0, for: 5)
        #expect(arrivedAt(.walk, fiftyAway) { _ in 20 } == nil)
        #expect(arrivedAt(.transit, fiftyAway) { _ in 20 } == 1)
        #expect(arrivedAt(.drive, fiftyAway) { _ in 20 } == 1)
    }

    // The M3 field test: the street behind the house, ~35–70 m away in a straight line, 4 minutes' walk round.
    @Test("Behind the house: walking along the back street doesn't arrive")
    func behindTheHouseWalking() {
        let backStreet = (0..<120).map { fix(north(60), after: Double($0)) }
        #expect(arrivedAt(.walk, backStreet) { _ in 240 } == nil)
    }

    @Test("Behind the house: inside the radius, but MapKit says 4 minutes left, so not arrived")
    func behindTheHouseMapKitSaysNo() {
        let mapKit: (Coordinate) -> Double? = { [home] at in at.distance(to: home) < 20 ? 10 : 240 }
        // Close enough for the walking radius, standing there for two minutes.
        #expect(arrivedAt(.walk, standing(at: north(35), from: 0, for: 120), mapKit: mapKit) == nil)
        // Driving: the back street at 70 m is inside the 80 m radius; still not arrived.
        #expect(arrivedAt(.drive, standing(at: north(70), from: 0, for: 120), mapKit: mapKit) == nil)
    }

    @Test("Behind the house, then round to the front door: arrives at the door, not before")
    func behindTheHouseThenRound() {
        let mapKit: (Coordinate) -> Double? = { [home] at in at.distance(to: home) < 20 ? 10 : 240 }
        var walk = standing(at: north(35), from: 0, for: 40)                             // back street
        walk += [fix(east(80), after: 60), fix(east(150), after: 120), fix(east(80), after: 180)] // round the block
        walk += standing(at: east(10), from: 230, for: 10)                               // the front door
        #expect(arrivedAt(.walk, walk, mapKit: mapKit) == 231)
    }

    @Test("Only fixes accurate to 25 m count")
    func accuracy() {
        #expect(arrivedAt(.walk, standing(at: home, from: 0, for: 120, accuracy: 30)) { _ in 0 } == nil)
        #expect(arrivedAt(.walk, standing(at: home, from: 0, for: 120, accuracy: 1500)) { _ in 0 } == nil) // Precise Location off
        #expect(arrivedAt(.walk, standing(at: home, from: 0, for: 120, accuracy: -1)) { _ in 0 } == nil)
        #expect(arrivedAt(.walk, standing(at: home, from: 0, for: 2, accuracy: 25)) { _ in 0 } == 1)
    }

    @Test("One fix isn't enough: two in a row, and an accurate fix outside starts again")
    func twoInARow() {
        var check = ArrivalCheck(destination: home, mode: .walk)
        #expect(check.observe(fix(north(10), after: 0)) == .keepGoing)
        #expect(check.observe(fix(north(60), after: 5)) == .keepGoing) // outside: starts again
        #expect(!check.isInside)
        #expect(check.observe(fix(north(10), after: 10)) == .keepGoing)
        #expect(check.observe(fix(north(5), after: 11)) == .askETA(from: north(5)))
    }

    @Test("Or 30 s inside, when later fixes are too coarse to count but don't show you've left")
    func thirtySeconds() {
        var check = ArrivalCheck(destination: home, mode: .walk)
        #expect(check.observe(fix(north(10), after: 0)) == .keepGoing)
        #expect(check.observe(fix(home, accuracy: 65, after: 29)) == .keepGoing)   // indoors: coarser fixes
        #expect(check.observe(fix(home, accuracy: 65, after: 30)) == .askETA(from: north(10)))
        // A coarse fix that's outside however wrong it is does count as leaving.
        var other = ArrivalCheck(destination: home, mode: .walk)
        _ = other.observe(fix(north(10), after: 0))
        _ = other.observe(fix(north(500), accuracy: 65, after: 10))
        #expect(other.observe(fix(home, accuracy: 65, after: 40)) == .keepGoing)
    }

    @Test("MapKit is asked again at most every 30 s while waiting")
    func recheckThrottle() {
        var check = ArrivalCheck(destination: home, mode: .drive)
        _ = check.observe(fix(north(70), after: 0))
        #expect(check.observe(fix(north(70), after: 1)) == .askETA(from: north(70)))
        #expect(check.observe(fix(north(70), after: 20)) == .keepGoing)
        #expect(check.observe(fix(north(70), after: 31)) == .askETA(from: north(70)))
    }

    @Test("MapKit must say under a minute; no answer isn't an arrival")
    func mapKitGate() {
        #expect(ArrivalRules.etaConfirms(59))
        #expect(!ArrivalRules.etaConfirms(60))
        #expect(!ArrivalRules.etaConfirms(nil))
        #expect(arrivedAt(.walk, standing(at: home, from: 0, for: 120)) { _ in nil } == nil)
        // Transit ends on foot; driving is checked by car.
        #expect(ArrivalRules.etaMode(for: .transit) == .walk)
        #expect(ArrivalRules.etaMode(for: .walk) == .walk)
        #expect(ArrivalRules.etaMode(for: .drive) == .drive)
    }
}
