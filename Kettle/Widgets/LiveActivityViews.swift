import SwiftUI

// The Live Activity's pieces, in the ring design (v2 decision 4): a deep teal ground, white ink, a mint ring
// and road bar, amber when late. Plain SwiftUI and LiveTripDisplay only, so the layout is easy to follow; the
// ActivityConfiguration in KettleLiveActivity.swift puts them in place.

enum LivePalette {
    static let teal = Color(red: 0.03, green: 0.29, blue: 0.29)
    static let mint = Color(red: 0.55, green: 0.93, blue: 0.78)
    static let amber = Color(red: 1.0, green: 0.74, blue: 0.24)
    static let ink = Color.white
    static let quiet = Color.white.opacity(0.7)
    static let track = Color.white.opacity(0.2)

    static func accent(_ tone: LiveTripDisplay.Tone) -> Color {
        tone == .late ? amber : mint
    }
}

/// The "little clock": a ring that fills from departure to the start of the window, with that time inside.
/// The fill follows the clock by itself (`ProgressView(timerInterval:)`), with no pushes needed.
struct TripRing: View {
    let display: LiveTripDisplay
    var lineWidth: CGFloat = 4
    /// Minimal and compact presentations have no room for the time.
    var showsTime = true

    var body: some View {
        ZStack {
            Circle().stroke(LivePalette.track, lineWidth: lineWidth)
            fill
            if showsTime { centre }
        }
        .padding(lineWidth / 2)
    }

    @ViewBuilder private var fill: some View {
        if let span = display.progress {
            ProgressView(timerInterval: span, countsDown: false) {
                EmptyView()
            } currentValueLabel: {
                EmptyView()
            }
            .progressViewStyle(.circular)
            .tint(LivePalette.accent(display.tone))
        } else {
            switch display.tone {
            case .arrived, .late:
                Circle().stroke(LivePalette.accent(display.tone), lineWidth: lineWidth)
            case .onTheWay, .cancelled:
                EmptyView()
            }
        }
    }

    @ViewBuilder private var centre: some View {
        switch display.tone {
        case .arrived:
            Image(systemName: "checkmark").font(.caption.bold()).foregroundStyle(LivePalette.mint)
        case .cancelled:
            Image(systemName: "xmark").font(.caption.bold()).foregroundStyle(LivePalette.quiet)
        case .onTheWay, .late:
            Text(display.windowStart ?? "–")
                .font(.system(size: 11, weight: .semibold, design: .rounded).monospacedDigit())
                .minimumScaleFactor(0.6)
                .lineLimit(1)
                .foregroundStyle(LivePalette.ink)
        }
    }
}

/// The road progress bar: the same span as the ring, drawn straight.
struct RoadBar: View {
    let display: LiveTripDisplay

    var body: some View {
        if let span = display.progress {
            ProgressView(timerInterval: span, countsDown: false) {
                EmptyView()
            } currentValueLabel: {
                EmptyView()
            }
            .progressViewStyle(.linear)
            .tint(LivePalette.accent(display.tone))
        } else {
            Capsule()
                .fill(display.tone == .cancelled ? LivePalette.track : LivePalette.accent(display.tone))
                .frame(height: 4)
        }
    }
}

/// The status line: "On the way", "Running late" in amber, "Arrived 18:52".
struct StatusLine: View {
    let display: LiveTripDisplay

    var body: some View {
        Text(display.status)
            .font(.subheadline.weight(display.tone == .late ? .semibold : .regular))
            .foregroundStyle(display.tone == .late ? LivePalette.amber : LivePalette.quiet)
            .lineLimit(1)
            .minimumScaleFactor(0.8) // "12 min late · Platform 10"
    }
}

/// Lock Screen banner (also StandBy): the ring on the left; name · destination, the window and the status on
/// the right; the road bar along the bottom.
struct LockScreenBanner: View {
    let display: LiveTripDisplay

    var body: some View {
        VStack(spacing: 10) {
            HStack(spacing: 14) {
                TripRing(display: display, lineWidth: 5)
                    .frame(width: 56, height: 56)
                VStack(alignment: .leading, spacing: 2) {
                    Text(display.title)
                        .font(.headline)
                        .foregroundStyle(LivePalette.ink)
                        .lineLimit(1)
                    Text(display.window)
                        .font(.title2.weight(.bold).monospacedDigit())
                        .foregroundStyle(LivePalette.ink)
                    StatusLine(display: display)
                }
                Spacer(minLength: 0)
            }
            RoadBar(display: display)
        }
        .padding(16)
    }
}

/// Apple Watch Smart Stack (and other small places): the ring and the window.
struct SmallBanner: View {
    let display: LiveTripDisplay

    var body: some View {
        HStack(spacing: 8) {
            TripRing(display: display, lineWidth: 3, showsTime: false)
                .frame(width: 26, height: 26)
            VStack(alignment: .leading, spacing: 0) {
                Text(display.title).font(.caption2).foregroundStyle(LivePalette.quiet).lineLimit(1)
                Text(display.window).font(.headline.monospacedDigit()).foregroundStyle(LivePalette.ink).lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .padding(10)
    }
}
