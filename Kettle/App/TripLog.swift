import Foundation
import Observation
import os

/// Every recalculation and send during a trip, to see why a window did or didn't move: in the phone's own log
/// (Console on a Mac), and the latest lines under Testing. Times and outcomes only: never a place or a coordinate.
/// Nothing here leaves the phone, and it's gone when the app closes.
@MainActor @Observable
final class TripLog {
    static let shared = TripLog()
    private(set) var lines: [String] = []
    @ObservationIgnored private let logger = Logger(subsystem: Bundle.main.bundleIdentifier ?? "app", category: "trip")
    private static let kept = 200

    func add(_ line: String) {
        logger.notice("\(line, privacy: .public)")
        let parts = Calendar.current.dateComponents([.hour, .minute, .second], from: Date())
        let time = String(format: "%02d:%02d:%02d", parts.hour ?? 0, parts.minute ?? 0, parts.second ?? 0)
        lines.append("\(time) \(line)")
        if lines.count > Self.kept { lines.removeFirst(lines.count - Self.kept) }
    }
}
