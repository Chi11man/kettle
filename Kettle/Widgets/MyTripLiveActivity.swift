import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

/// The traveller's own trip on their own phone: the same look as the others see, plus the two ways to end it.
struct MyTripLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: MyTripAttributes.self) { context in
            MyTripBanner(context: context)
                .activityBackgroundTint(LivePalette.teal)
                .activitySystemActionForegroundColor(LivePalette.ink)
        } dynamicIsland: { context in
            let display = LiveTripDisplay(context.attributes, state: context.state, isStale: context.isStale)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    TripRing(display: display, size: 44, lineWidth: 4)
                }
                DynamicIslandExpandedRegion(.center) {
                    VStack(spacing: 2) {
                        Text(display.title).font(.subheadline).foregroundStyle(LivePalette.quiet).lineLimit(1)
                        Text(display.mainLine)
                            .font(.title2.weight(.bold).monospacedDigit())
                            .foregroundStyle(LivePalette.ink)
                            .lineLimit(1)
                            .minimumScaleFactor(0.7)
                    }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    if context.state.trip.state == .enRoute {
                        VStack(spacing: 6) {
                            SentLine(text: context.state.sentLine, warning: context.state.warning)
                            TripIntentButtons(trip: context.attributes.trip, isAsking: context.state.isAsking == true)
                        }
                    }
                }
            } compactLeading: {
                TripRing(display: display, size: 24, lineWidth: 2.5)
            } compactTrailing: {
                Text(display.compactLine)
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .foregroundStyle(display.tone == .late ? LivePalette.amber : LivePalette.ink)
            } minimal: {
                TripRing(display: display, size: 24, lineWidth: 2.5)
            }
            .keylineTint(LivePalette.mint)
        }
    }
}

private struct MyTripBanner: View {
    let context: ActivityViewContext<MyTripAttributes>

    private var display: LiveTripDisplay {
        LiveTripDisplay(context.attributes, state: context.state, isStale: context.isStale)
    }

    /// Kept under 160 points tall, where iOS cuts a Lock Screen activity off: so no road bar, and one status line.
    var body: some View {
        VStack(spacing: 10) {
            HStack(spacing: 12) {
                TripRing(display: display, size: 48, lineWidth: 4.5)
                VStack(alignment: .leading, spacing: 1) {
                    Text(display.title).font(.subheadline.weight(.semibold)).foregroundStyle(LivePalette.ink).lineLimit(1)
                    Text(display.mainLine)
                        .font(.title3.weight(.bold).monospacedDigit())
                        .foregroundStyle(LivePalette.ink)
                        .lineLimit(1)
                    if context.state.warning == nil, display.tone != .onTheWay || context.state.sentLine == nil { StatusLine(display: display) }
                    else { SentLine(text: context.state.sentLine, warning: context.state.trip.state == .enRoute ? context.state.warning : nil) }
                }
                Spacer(minLength: 0)
            }
            if context.state.trip.state == .enRoute { TripIntentButtons(trip: context.attributes.trip, isAsking: context.state.isAsking == true) }
        }
        .padding(12)
    }
}

private struct SentLine: View {
    let text: String?
    var warning: String?

    var body: some View {
        if let text = warning ?? text {
            Text(text).font(.footnote).foregroundStyle(warning == nil ? LivePalette.quiet : LivePalette.amber).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// One row, to stay under the height limit. "Yes, still going" joins it only while "Still heading…?" is open; the
/// symbols make way for it.
private struct TripIntentButtons: View {
    let trip: Double
    let isAsking: Bool

    var body: some View {
        HStack(spacing: isAsking ? 6 : 10) {
            if isAsking {
                Button(intent: StillGoingIntent(trip: trip)) {
                    Text("Yes, still going").frame(maxWidth: .infinity)
                }
                .tint(LivePalette.amber)
            }
            Button(intent: ArrivedIntent(trip: trip)) {
                label("I've arrived", "checkmark").frame(maxWidth: .infinity)
            }
            .tint(LivePalette.mint)
            Button(intent: EndTripIntent(trip: trip)) {
                label("End trip", "xmark").frame(maxWidth: .infinity)
            }
            .tint(LivePalette.ink)
        }
        .font((isAsking ? Font.footnote : .subheadline).weight(.semibold))
        .lineLimit(1)
        .minimumScaleFactor(0.75)
        .buttonStyle(.bordered)
    }

    @ViewBuilder private func label(_ title: String, _ symbol: String) -> some View {
        if isAsking { Text(title) } else { Label(title, systemImage: symbol) }
    }
}
