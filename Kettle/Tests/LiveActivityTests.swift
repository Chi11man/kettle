import Foundation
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
        enum CodingKeys: String, CodingKey {
            case attributes, contentState = "content-state", lateTrain = "late-train-content-state", arrived = "arrived-content-state", noWindow = "no-window-content-state"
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

    @Test("On the way: name · destination, the window, and a ring from departure to the window's start")
    func onTheWay() {
        let d = LiveTripDisplay(attributes: fixture.attributes, state: fixture.contentState, isStale: false, now: at(10))
        #expect(d.title == "Sam · Home")
        #expect(d.window == "18:40–18:55")
        #expect(d.compactWindow == "18:40–55")
        #expect(d.windowStart == "18:40")
        #expect(d.status == "On the way")
        #expect(d.tone == .onTheWay)
        #expect(d.progress == at(0)...at(40))
    }

    @Test("Late once stale (the window's end passed without an update), or past the window when drawn")
    func late() {
        let stale = LiveTripDisplay(attributes: fixture.attributes, state: fixture.contentState, isStale: true, now: at(50))
        #expect(stale.tone == .late)
        #expect(stale.status == "Running late")
        #expect(stale.progress == nil)
        let past = LiveTripDisplay(attributes: fixture.attributes, state: fixture.contentState, isStale: false, now: at(56))
        #expect(past.tone == .late)
        let inWindow = LiveTripDisplay(attributes: fixture.attributes, state: fixture.contentState, isStale: false, now: at(55))
        #expect(inWindow.tone == .onTheWay)
    }

    @Test("A late train is amber, says how late, and still fills its ring")
    func lateTrain() {
        let d = LiveTripDisplay(attributes: fixture.attributes, state: fixture.lateTrain, isStale: false, now: at(10))
        #expect(d.tone == .late)
        #expect(d.status == "5 min late · Platform 3")
        #expect(d.progress == at(0)...at(40))
        #expect(fixture.contentState.late == nil) // other trips don't carry the field
    }

    @Test func arrivedAndCancelled() {
        let arrived = LiveTripDisplay(attributes: fixture.attributes, state: fixture.arrived, isStale: true, now: at(70))
        #expect(arrived.tone == .arrived)
        #expect(arrived.status == "Arrived 18:38")
        #expect(arrived.progress == nil)
        let cancelled = LiveTripDisplay(attributes: fixture.attributes, state: fixture.noWindow, isStale: false, now: at(5))
        #expect(cancelled.tone == .cancelled)
        #expect(cancelled.window == "–" && cancelled.compactWindow == "–" && cancelled.windowStart == nil)
        #expect(cancelled.status == "Cancelled")
    }

    @Test("Compact window: shortened within an hour, full across hours")
    func compactWindow() {
        #expect(LiveTripDisplay.compact(etaEarly: t0 + 2400, etaLate: t0 + 3300) == "18:40–55")
        #expect(LiveTripDisplay.compact(etaEarly: t0 + 3000, etaLate: t0 + 3900) == "18:50–19:05")
        #expect(LiveTripDisplay.compact(etaEarly: nil, etaLate: t0) == nil)
    }

    @Test("No ring fill when the window starts at or before departure")
    func noFillWithoutASpan() {
        var state = fixture.contentState
        state.etaEarly = t0
        #expect(LiveTripDisplay(attributes: fixture.attributes, state: state, isStale: false, now: at(0)).progress == nil)
    }
}
