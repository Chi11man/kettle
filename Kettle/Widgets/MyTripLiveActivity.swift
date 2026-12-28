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
                    if context.state.trip.state == .enRoute { EndTripIntentButtons(trip: context.attributes.trip) }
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

    var body: some View {
        VStack(spacing: 0) {
            LockScreenBanner(display: LiveTripDisplay(context.attributes, state: context.state, isStale: context.isStale))
            if context.state.trip.state == .enRoute {
                EndTripIntentButtons(trip: context.attributes.trip)
                    .padding([.horizontal, .bottom], 16)
            }
        }
    }
}

private struct EndTripIntentButtons: View {
    let trip: Double

    var body: some View {
        HStack(spacing: 10) {
            Button(intent: ArrivedIntent(trip: trip)) {
                Label("I've arrived", systemImage: "checkmark").frame(maxWidth: .infinity)
            }
            .tint(LivePalette.mint)
            Button(intent: EndTripIntent(trip: trip)) {
                Label("End trip", systemImage: "xmark").frame(maxWidth: .infinity)
            }
            .tint(LivePalette.ink)
        }
        .font(.subheadline.weight(.semibold))
        .lineLimit(1)
        .buttonStyle(.bordered)
    }
}
