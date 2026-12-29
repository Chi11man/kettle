import Foundation
import Testing

@Suite("Location that has gone, and location that's only quiet")
struct LocationHealthTests {
    let t0 = 1_766_253_600.0

    /// Looks every 15 seconds up to `until`, as the app does. `fix`: when the newest fix was taken, at that moment.
    func run(_ health: inout LocationHealth, _ seconds: ClosedRange<Double>, allowed: Bool = true, fix: (Double) -> Double?) {
        for s in stride(from: seconds.lowerBound, through: seconds.upperBound, by: 15) {
            health.look(now: t0 + s, latestFix: fix(s).map { t0 + $0 }, isAllowed: allowed)
        }
    }

    @Test("Moving, or parked with fixes still coming: working, however long")
    func parked() {
        var health = LocationHealth(now: t0)
        run(&health, 0...7200) { $0 - 20 }
        #expect(health.state == .working)
    }

    @Test("Parked, and iOS sends nothing until it's asked: checked, and never called lost")
    func parkedAndQuiet() {
        var health = LocationHealth(now: t0)
        var newest = 0.0, checks = 0
        for s in stride(from: 0.0, through: 3600, by: 15) {
            let before = health.state
            health.look(now: t0 + s, latestFix: t0 + newest, isAllowed: true)
            #expect(health.state != .lost)
            if health.state == .checking, before != .checking { checks += 1; newest = s + 5 } // asking brings one
        }
        #expect(checks > 10)
    }

    @Test("Nothing, even when asked: lost, and working again with the next fix")
    func lost() {
        var health = LocationHealth(now: t0)
        run(&health, 0...105) { _ in 0 }
        #expect(health.state == .working)
        run(&health, 120...225) { _ in 0 }
        #expect(health.state == .checking)
        #expect(!health.state.isWorking) // already not worked out from the old position
        run(&health, 240...600) { _ in 0 }
        #expect(health.state == .lost)
        run(&health, 615...615) { _ in 610 }
        #expect(health.state == .working)
    }

    @Test("An old fix handed over late doesn't count as a new one")
    func oldFix() {
        var health = LocationHealth(now: t0)
        run(&health, 0...600) { _ in 30 }
        #expect(health.state == .lost)
    }

    @Test("Woken after iOS had suspended the app: location gets its chance first")
    func suspended() {
        var health = LocationHealth(now: t0)
        run(&health, 0...150) { _ in 0 }
        #expect(health.state == .checking)
        run(&health, 7200...7275) { _ in 0 }
        #expect(health.state == .checking)
    }

    @Test("Refused: at once, however fresh the last fix, and back when it's allowed")
    func refused() {
        var health = LocationHealth(now: t0)
        run(&health, 0...0, allowed: false) { _ in 0 }
        #expect(health.state == .refused)
        run(&health, 15...15) { _ in 14 }
        #expect(health.state == .working)
    }

    @Test("What the traveller is told: only when it matters")
    func words() {
        for state in [LocationHealth.State.working, .checking] {
            #expect(state.note(isTrain: false) == nil && state.line(isTrain: false) == nil)
        }
        #expect(LocationHealth.State.lost.note(isTrain: false)?.contains("last estimate") == true)
        #expect(LocationHealth.State.refused.note(isTrain: false)?.contains("Settings") == true)
        #expect(LocationHealth.State.lost.note(isTrain: true) == nil) // the Worker follows the train
        #expect(LocationHealth.State.refused.note(isTrain: true)?.contains("I've arrived") == true)
    }
}
