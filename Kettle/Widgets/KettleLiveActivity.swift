import ActivityKit
import SwiftUI
import WidgetKit

/// M0 placeholder Live Activity: plain text in every presentation. The ring design comes in M5.
struct KettleLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: KettleTripAttributes.self) { context in
            // Lock Screen and banner
            VStack(alignment: .leading, spacing: 4) {
                Text("\(context.attributes.travellerName) · \(context.state.destinationName)")
                    .font(.headline)
                Text(windowText(context.state))
                    .font(.title2.bold())
                Text(context.state.statusText)
                    .font(.subheadline)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
            .foregroundStyle(.white)
            .activityBackgroundTint(Self.teal)
            .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Text(context.attributes.travellerName)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Text(windowText(context.state))
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(context.state.destinationName)
                }
            } compactLeading: {
                Image(systemName: "clock")
            } compactTrailing: {
                Text(windowText(context.state))
            } minimal: {
                Image(systemName: "clock")
            }
        }
    }

    private static let teal = Color(red: 0.06, green: 0.46, blue: 0.43)

    private func windowText(_ state: KettleTripAttributes.ContentState) -> String {
        TripMath.formatWindow(etaEarly: state.etaEarly, etaLate: state.etaLate) ?? "–"
    }
}
