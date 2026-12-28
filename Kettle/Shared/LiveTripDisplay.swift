import Foundation

/// What the Live Activity shows, worked out from its attributes and state. Pure, so it's unit tested; the
/// views (Widgets/LiveActivityViews.swift) only lay it out.
struct LiveTripDisplay: Equatable, Sendable {
    enum Tone: Equatable, Sendable {
        case onTheWay, late, arrived, cancelled
    }

    /// Inside the ring.
    enum Centre: Equatable, Sendable {
        /// Counts down by itself: `left` when drawn, reaching 0 at `zero`.
        case minutes(left: Int, zero: Date)
        case now, tick, cross
        /// Under way with no times.
        case unknown
    }

    /// "Sam · Home"
    let title: String
    /// "18:40–18:55", then "Arrived", or how the trip ended: "Train cancelled".
    let mainLine: String
    /// The compact Dynamic Island: "18:40–55" when both ends share the hour, "Arrived" or "Ended".
    let compactLine: String
    let centre: Centre
    let status: String
    let tone: Tone
    /// The ring and the road bar fill over this span: departure → middle of the window. nil: nothing to fill
    /// (arrived, cancelled, late, or no times).
    let progress: ClosedRange<Date>?

    /// `isStale`: the system's flag, set at the push's stale date: the middle of the window. iOS redraws then, which
    /// is what turns the last "1m" into "Now".
    init(attributes: KettleTripAttributes, state: LiveTripState, isStale: Bool, now: Date = Date()) {
        title = "\(attributes.travellerName) · \(state.destinationName)"
        let middle = TripMath.middle(etaEarly: state.etaEarly, etaLate: state.etaLate)
        let pastWindow = state.etaLate.map { now.timeIntervalSince1970 > $0 } ?? false
        switch state.state {
        case .arrived:
            tone = .arrived
            mainLine = "Arrived"
            compactLine = "Arrived"
            centre = .tick
            // "Arrived 18:38" from the Worker: the main line already says the first word.
            status = state.statusText.replacingOccurrences(of: "Arrived ", with: "At ")
        case .cancelled:
            tone = .cancelled
            mainLine = state.headline ?? "Trip cancelled"
            compactLine = "Ended"
            centre = .cross
            status = state.statusText
        case .enRoute:
            tone = pastWindow || state.late == true ? .late : .onTheWay
            mainLine = TripMath.formatWindow(etaEarly: state.etaEarly, etaLate: state.etaLate) ?? "–"
            compactLine = Self.compact(etaEarly: state.etaEarly, etaLate: state.etaLate) ?? "–"
            centre = Self.minutesLeft(to: middle, isStale: isStale, now: now)
            // A late train's own words say more: "5 min late".
            status = tone == .late && state.late != true ? "Running late" : state.statusText
        }

        let lateTrain = tone == .late && state.late == true && !pastWindow // still making its way
        if tone == .onTheWay || lateTrain, let middle, middle > attributes.leftAt {
            progress = Date(timeIntervalSince1970: attributes.leftAt)...Date(timeIntervalSince1970: middle)
        } else {
            progress = nil
        }
    }

    /// Part minutes count as whole ones ("1m" until the middle of the window). The system's countdown rounds down, so it
    /// runs to 59 seconds after that.
    private static func minutesLeft(to middle: Double?, isStale: Bool, now: Date) -> Centre {
        guard let middle else { return .unknown }
        let left = middle - now.timeIntervalSince1970
        guard left > 0, !isStale else { return .now }
        return .minutes(left: Int((left / 60).rounded(.up)), zero: Date(timeIntervalSince1970: middle + 59))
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
