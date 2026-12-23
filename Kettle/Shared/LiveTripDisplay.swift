import Foundation

/// What the Live Activity shows, worked out from its attributes and state. Pure, so it's unit tested; the
/// views (Widgets/LiveActivityViews.swift) only lay it out.
struct LiveTripDisplay: Equatable, Sendable {
    enum Tone: Equatable, Sendable {
        case onTheWay, late, arrived, cancelled
    }

    /// "Sam · Home"
    let title: String
    /// "18:40–18:55", or "–" with no times.
    let window: String
    /// "18:40–55" when both ends share the hour: for the compact Dynamic Island.
    let compactWindow: String
    /// Inside the ring: the start of the window, "18:40".
    let windowStart: String?
    let status: String
    let tone: Tone
    /// The ring and the road bar fill over this span: departure → start of the window. nil: nothing to fill
    /// (arrived, cancelled, late, or no times).
    let progress: ClosedRange<Date>?

    /// `isStale`: the system's flag, set at the push's stale date (the end of the window) if no newer update came.
    init(attributes: KettleTripAttributes, state: LiveTripState, isStale: Bool, now: Date = Date()) {
        title = "\(attributes.travellerName) · \(state.destinationName)"
        window = TripMath.formatWindow(etaEarly: state.etaEarly, etaLate: state.etaLate) ?? "–"
        compactWindow = Self.compact(etaEarly: state.etaEarly, etaLate: state.etaLate) ?? "–"
        windowStart = state.etaEarly.map(TripMath.formatTime)

        let pastWindow = state.etaLate.map { now.timeIntervalSince1970 > $0 } ?? false
        switch state.state {
        case .arrived: tone = .arrived
        case .cancelled: tone = .cancelled
        case .enRoute: tone = isStale || pastWindow || state.late == true ? .late : .onTheWay
        }
        // A late train's own words say more: "5 min late".
        status = tone == .late && state.late != true ? "Running late" : state.statusText

        let lateTrain = tone == .late && state.late == true && !isStale && !pastWindow // still making its way
        if tone == .onTheWay || lateTrain, let early = state.etaEarly, early > attributes.leftAt {
            progress = Date(timeIntervalSince1970: attributes.leftAt)...Date(timeIntervalSince1970: early)
        } else {
            progress = nil
        }
    }

    /// "18:40–55" within one hour, "18:50–19:05" across hours.
    static func compact(etaEarly: Double?, etaLate: Double?) -> String? {
        guard let full = TripMath.formatWindow(etaEarly: etaEarly, etaLate: etaLate) else { return nil }
        let ends = full.components(separatedBy: "–")
        guard ends.count == 2, ends[0].count == 5, ends[1].count == 5, ends[0].prefix(3) == ends[1].prefix(3) else {
            return full
        }
        return "\(ends[0])–\(ends[1].suffix(2))"
    }
}
