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

/// The "little clock": a ring that fills from departure to the middle of the window, with the minutes left inside.
/// The fill (`ProgressView(timerInterval:)`) and the minutes follow the clock by themselves, with no pushes needed.
struct TripRing: View {
    let display: LiveTripDisplay
    let size: CGFloat
    let lineWidth: CGFloat

    var body: some View {
        ZStack {
            Circle().stroke(LivePalette.track, lineWidth: lineWidth)
            fill
            centre
        }
        .padding(lineWidth / 2)
        .frame(width: size, height: size)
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
        switch display.centre {
        case .tick:
            Image(systemName: "checkmark").font(.system(size: size * 0.36, weight: .bold)).foregroundStyle(LivePalette.mint)
        case .cross:
            Image(systemName: "xmark").font(.system(size: size * 0.36, weight: .bold)).foregroundStyle(LivePalette.quiet)
        case .now:
            Text("Now").font(font(0.32)).lineLimit(1).foregroundStyle(LivePalette.ink)
        case .minutes(let left, let zero):
            MinutesLeft(zero: zero, font: font(left < 100 ? 0.32 : 0.25), width: size * 0.72 + 3) // small text is set wider
        case .unknown:
            Text("–").font(font(0.32)).foregroundStyle(LivePalette.ink)
        }
    }

    private func font(_ share: CGFloat) -> Font {
        .system(size: size * share, weight: .semibold, design: .rounded).monospacedDigit()
    }
}

/// "30m", counting down by itself between pushes. Change this with care, and check it on a phone:
/// - The system redraws only its own formats in a Live Activity, so no custom `FormatStyle`.
/// - `.offset` ticks on the minute. `Date.ComponentsFormatStyle` prints the same but never ticks, and
///   `.timer(countingDownIn:)` in whole minutes is reported to stick.
/// - `.sizeDependent` picks "30m" over "30 minutes" because the frame only has room for that.
private struct MinutesLeft: View {
    let zero: Date
    let font: Font
    let width: CGFloat

    var body: some View {
        Text(.currentDate, format: .offset(to: zero, allowedFields: [.minute], maxFieldCount: 1, sign: .never))
            .textVariant(.sizeDependent)
            .font(font)
            .lineLimit(1)
            .multilineTextAlignment(.center)
            .foregroundStyle(LivePalette.ink)
            .frame(width: width)
            .environment(\.locale, Locale(identifier: "en_GB"))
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

/// The status line: "On the way", "Running late" in amber, "At 18:52", "Trip ended".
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

/// Lock Screen banner (also StandBy): the ring on the left; name · destination, the window (or how the trip ended) and the status on
/// the right; the road bar along the bottom.
struct LockScreenBanner: View {
    let display: LiveTripDisplay

    var body: some View {
        VStack(spacing: 10) {
            HStack(spacing: 14) {
                TripRing(display: display, size: 56, lineWidth: 5)
                VStack(alignment: .leading, spacing: 2) {
                    Text(display.title)
                        .font(.headline)
                        .foregroundStyle(LivePalette.ink)
                        .lineLimit(1)
                    Text(display.mainLine)
                        .font(.title2.weight(.bold).monospacedDigit())
                        .foregroundStyle(LivePalette.ink)
                        .lineLimit(1)
                    StatusLine(display: display)
                }
                Spacer(minLength: 0)
            }
            RoadBar(display: display)
        }
        .padding(16)
    }
}

/// Apple Watch Smart Stack (and other small places): the ring and the main line.
struct SmallBanner: View {
    let display: LiveTripDisplay

    var body: some View {
        HStack(spacing: 8) {
            TripRing(display: display, size: 28, lineWidth: 2.5)
            VStack(alignment: .leading, spacing: 0) {
                Text(display.title).font(.caption2).foregroundStyle(LivePalette.quiet).lineLimit(1)
                Text(display.mainLine).font(.headline.monospacedDigit()).foregroundStyle(LivePalette.ink).lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .padding(10)
    }
}
