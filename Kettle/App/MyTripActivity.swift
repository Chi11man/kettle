import Foundation
#if canImport(ActivityKit)
// Activity isn't Sendable; everything here stays on the main actor.
@preconcurrency import ActivityKit
#endif

/// The traveller's own Live Activity: started when the trip starts, updated by the app as the window moves, ended with
/// the trip. Changes run one after another, so an update can't overtake the end.
@MainActor
final class MyTripActivity {
    private var last: Task<Void, Never>?
    /// The trip it was started for: one that's swiped away isn't started again.
    private var startedFor: Double?

    /// How long "Trip ended" stays on the Lock Screen after the hard end.
    static let expiredStays: Double = 5 * 60

    func show(_ state: MyTripState, mode: TravelMode, trip: Double) {
        #if canImport(ActivityKit)
        then {
            let content = ActivityContent(state: state, staleDate: state.trip.etaEarly.map { Date(timeIntervalSince1970: $0) })
            await self.end(where: { $0 != trip }, showing: nil, stays: nil)
            if let mine = Activity<MyTripAttributes>.activities.first(where: { $0.attributes.trip == trip }) {
                self.startedFor = trip
                await mine.update(content)
            } else if self.startedFor != trip,
                      // Only works with the app on screen. If not, the next update tries again.
                      (try? Activity.request(attributes: MyTripAttributes(mode: mode, trip: trip), content: content)) != nil {
                self.startedFor = trip
            }
        }
        #endif
    }

    /// No trip any more. `final`: what to leave on the Lock Screen for a few minutes; nil takes it away at once.
    func end(showing final: MyTripState? = nil) {
        #if canImport(ActivityKit)
        then { await self.end(where: { _ in true }, showing: final, stays: final == nil ? nil : Self.expiredStays) }
        #endif
    }

    #if canImport(ActivityKit)
    private func end(where isOver: (Double) -> Bool, showing state: MyTripState?, stays: Double?) async {
        for activity in Activity<MyTripAttributes>.activities where isOver(activity.attributes.trip) {
            let policy: ActivityUIDismissalPolicy = stays.map { .after(Date().addingTimeInterval($0)) } ?? .immediate
            await activity.end(state.map { ActivityContent(state: $0, staleDate: nil) }, dismissalPolicy: policy)
        }
    }

    private func then(_ work: @escaping @MainActor () async -> Void) {
        let previous = last
        last = Task {
            await previous?.value
            await work()
        }
    }
    #endif

    /// Everything asked for so far has been done: awaited before iOS may put the app back to sleep.
    func settled() async { await last?.value }
}
