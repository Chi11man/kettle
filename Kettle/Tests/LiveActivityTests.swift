import Foundation
import SwiftUI
import Testing

/// fixtures/live-activity.json is what the Worker sends (checked in test/v2push.test.ts). ActivityKit decodes push
/// payloads with a plain JSONDecoder, so a plain JSONDecoder here proves the types match.
@Suite("Live Activity: the Worker's pushes decode, and the display reads right")
struct LiveActivityTests {
    struct Fixture: Decodable {
        let attributes: KettleTripAttributes
        let contentState: LiveTripState
        let lateTrain: LiveTripState
        let arrived: LiveTripState
        let noWindow: LiveTripState
        let trainCancelled: LiveTripState
        let trainChanged: LiveTripState
        let expired: LiveTripState
        enum CodingKeys: String, CodingKey {
            case attributes, contentState = "content-state", lateTrain = "late-train-content-state", arrived = "arrived-content-state", noWindow = "no-window-content-state"
            case trainCancelled = "train-cancelled-content-state", trainChanged = "train-changed-content-state", expired = "expired-content-state"
        }
    }

    let fixture: Fixture = {
        do {
            return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: FixtureFile.url("live-activity")))
        } catch {
            fatalError("Can't decode live-activity.json: \(error)")
        }
    }()

    var t0: Double { fixture.attributes.leftAt }
    func at(_ minutes: Double) -> Date { Date(timeIntervalSince1970: t0 + minutes * 60) }

    @Test func theWorkersPayloadDecodes() {
        #expect(fixture.attributes == KettleTripAttributes(travellerId: "u_sam", travellerName: "Sam", mode: .drive, leftAt: t0))
        #expect(fixture.contentState == LiveTripState(destinationName: "Home", etaEarly: t0 + 2400, etaLate: t0 + 3300,
                                                      state: .enRoute, statusText: "On the way", updatedAt: t0))
        #expect(fixture.arrived.state == .arrived)
        #expect(fixture.noWindow.etaEarly == nil && fixture.noWindow.state == .cancelled)
    }

    @Test("On the way: name · destination, the window, and a ring from departure to the middle of the window")
    func onTheWay() {
        let d = LiveTripDisplay(attributes: fixture.attributes, state: fixture.contentState, isStale: false, now: at(10))
        #expect(d.title == "Sam · Home")
        #expect(d.mainLine == "18:40–18:55")
        #expect(d.compactLine == "18:40–55")
        #expect(d.centre == .minutes(left: 38, zero: at(48).addingTimeInterval(59)))
        #expect(d.status == "On the way")
        #expect(d.tone == .onTheWay)
        #expect(d.progress == at(0)...at(48))
    }

    @Test("The ring counts whole minutes to the middle of the window, then says Now")
    func minutesLeft() {
        func centre(_ minutes: Double, isStale: Bool = false) -> LiveTripDisplay.Centre {
            LiveTripDisplay(attributes: fixture.attributes, state: fixture.contentState, isStale: isStale, now: at(minutes)).centre
        }
        let zero = at(48).addingTimeInterval(59) // 18:40–18:55: the middle is 18:47:30, shown as 18:48
        #expect(centre(0) == .minutes(left: 48, zero: zero))
        #expect(centre(46.5) == .minutes(left: 2, zero: zero))
        #expect(centre(47.9) == .minutes(left: 1, zero: zero))
        #expect(centre(40) == .minutes(left: 8, zero: zero)) // the window has started
        #expect(centre(48) == .now)
        #expect(centre(50) == .now)
        #expect(centre(47.99, isStale: true) == .now) // iOS redraws at the stale date, perhaps a moment early
        var noTimes = fixture.contentState
        noTimes.etaEarly = nil
        #expect(LiveTripDisplay(attributes: fixture.attributes, state: noTimes, isStale: false, now: at(0)).centre == .unknown)
    }

    @Test("The system's own countdown reads the same minutes, rounded up")
    func countdownFormat() {
        let format = SystemFormatStyle.DateOffset(to: at(40).addingTimeInterval(59), allowedFields: [.minute], maxFieldCount: 1, sign: .never)
            .locale(Locale(identifier: "en_GB"))
        #expect(String(format.format(at(10)).characters) == "30 minutes")
        #expect(String(format.format(at(38.5)).characters) == "2 minutes")
        #expect(String(format.format(at(39.5)).characters) == "1 minute")
    }

    @Test("Late past the window's end; stale only means the countdown is over")
    func late() {
        let stale = LiveTripDisplay(attributes: fixture.attributes, state: fixture.contentState, isStale: true, now: at(48))
        #expect(stale.tone == .onTheWay)
        #expect(stale.status == "On the way")
        let past = LiveTripDisplay(attributes: fixture.attributes, state: fixture.contentState, isStale: false, now: at(56))
        #expect(past.tone == .late)
        #expect(past.status == "Running late")
        #expect(past.progress == nil)
        let inWindow = LiveTripDisplay(attributes: fixture.attributes, state: fixture.contentState, isStale: false, now: at(55))
        #expect(inWindow.tone == .onTheWay)
    }

    @Test("A late train is amber, says how late, and still fills its ring")
    func lateTrain() {
        let d = LiveTripDisplay(attributes: fixture.attributes, state: fixture.lateTrain, isStale: false, now: at(10))
        #expect(d.tone == .late)
        #expect(d.status == "5 min late · Platform 3")
        #expect(d.progress == at(0)...at(48))
        #expect(fixture.contentState.late == nil) // other trips don't carry the field
    }

    @Test func arrivedAndCancelled() {
        let arrived = LiveTripDisplay(attributes: fixture.attributes, state: fixture.arrived, isStale: true, now: at(70))
        #expect(arrived.tone == .arrived)
        #expect(arrived.mainLine == "Arrived" && arrived.compactLine == "Arrived")
        #expect(arrived.centre == .tick)
        #expect(arrived.status == "At 18:38")
        #expect(arrived.progress == nil)
        let cancelled = LiveTripDisplay(attributes: fixture.attributes, state: fixture.noWindow, isStale: false, now: at(5))
        #expect(cancelled.tone == .cancelled)
        #expect(cancelled.mainLine == "Trip cancelled" && cancelled.compactLine == "Ended")
        #expect(cancelled.centre == .cross)
        #expect(cancelled.status == "Trip ended")
        for (state, line) in [(fixture.trainCancelled, "Train cancelled"), (fixture.trainChanged, "Train changed")] {
            let d = LiveTripDisplay(attributes: fixture.attributes, state: state, isStale: false, now: at(5))
            #expect(d.mainLine == line && d.status == "Trip ended" && d.tone == .cancelled)
        }
    }

    @Test("Expired: Trip ended, on the others' phones and the traveller's own")
    func expired() {
        let d = LiveTripDisplay(attributes: fixture.attributes, state: fixture.expired, isStale: false, now: at(5))
        #expect(d.mainLine == "Trip ended" && d.status == "No arrival recorded" && d.tone == .cancelled)
        #expect(LiveTripState.expired(destinationName: "Home", now: fixture.expired.updatedAt) == fixture.expired)
    }

    @Test("The traveller's own reads the same as the others'")
    func ownTrip() {
        let own = LiveTripDisplay(MyTripAttributes(mode: .drive, trip: t0), state: MyTripState(trip: fixture.contentState), isStale: false, now: at(10))
        #expect(own.title == "You · Home" && own.mainLine == "18:40–18:55")
    }

    @Test("Compact window: shortened within an hour, full across hours")
    func compactWindow() {
        #expect(LiveTripDisplay.compact(etaEarly: t0 + 2400, etaLate: t0 + 3300) == "18:40–55")
        #expect(LiveTripDisplay.compact(etaEarly: t0 + 3000, etaLate: t0 + 3900) == "18:50–19:05")
        #expect(LiveTripDisplay.compact(etaEarly: nil, etaLate: t0) == nil)
    }

    @Test("No ring fill when the middle of the window is at or before departure")
    func noFillWithoutASpan() {
        var state = fixture.contentState
        state.etaEarly = t0
        state.etaLate = t0
        #expect(LiveTripDisplay(attributes: fixture.attributes, state: state, isStale: false, now: at(0)).progress == nil)
    }
}
