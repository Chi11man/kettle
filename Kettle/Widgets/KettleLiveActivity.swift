import ActivityKit
import SwiftUI
import WidgetKit

/// The Live Activity for someone else's trip. Started, updated and ended by the Worker's pushes; this phone's own
/// trips never get one. Layout pieces are in LiveActivityViews.swift, wording and timing in LiveTripDisplay.
struct KettleLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: KettleTripAttributes.self) { context in
            LiveBannerContent(display: Self.display(context))
                .activityBackgroundTint(LivePalette.teal)
                .activitySystemActionForegroundColor(LivePalette.ink)
        } dynamicIsland: { context in
            let display = Self.display(context)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    TripRing(display: display, lineWidth: 5)
                        .frame(width: 52, height: 52)
                }
                DynamicIslandExpandedRegion(.center) {
                    VStack(spacing: 2) {
                        Text(display.title)
                            .font(.subheadline)
                            .foregroundStyle(LivePalette.quiet)
                            .lineLimit(1)
                        Text(display.window)
                            .font(.title.weight(.bold).monospacedDigit())
                            .foregroundStyle(LivePalette.ink)
                            .lineLimit(1)
                            .minimumScaleFactor(0.7)
                    }
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Image(systemName: context.attributes.mode.liveSymbol)
                        .font(.title3)
                        .foregroundStyle(LivePalette.mint)
                        .frame(width: 52, height: 52)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(spacing: 6) {
                        StatusLine(display: display)
                        RoadBar(display: display)
                    }
                    .padding(.horizontal, 4)
                }
            } compactLeading: {
                TripRing(display: display, lineWidth: 3, showsTime: false)
                    .frame(width: 20, height: 20)
            } compactTrailing: {
                Text(display.compactWindow)
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .foregroundStyle(display.tone == .late ? LivePalette.amber : LivePalette.ink)
            } minimal: {
                TripRing(display: display, lineWidth: 3, showsTime: false)
                    .frame(width: 20, height: 20)
            }
            .keylineTint(LivePalette.mint)
        }
        // Apple Watch Smart Stack uses the small layout; StandBy scales the Lock Screen banner.
        .supplementalActivityFamilies([.small, .medium])
    }

    static func display(_ context: ActivityViewContext<KettleTripAttributes>) -> LiveTripDisplay {
        LiveTripDisplay(attributes: context.attributes, state: context.state, isStale: context.isStale)
    }
}

/// The banner, or its small form on the Apple Watch Smart Stack.
private struct LiveBannerContent: View {
    let display: LiveTripDisplay
    @Environment(\.activityFamily) private var family

    var body: some View {
        switch family {
        case .small: SmallBanner(display: display)
        default: LockScreenBanner(display: display)
        }
    }
}

private extension TravelMode {
    var liveSymbol: String {
        switch self {
        case .drive: "car.fill"
        case .walk: "figure.walk"
        case .transit: "bus.fill"
        case .train: "tram.fill"
        }
    }
}
