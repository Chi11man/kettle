import Foundation

/// The one update to the trip that may be on its way to the Worker. The end of the trip waits for it, or cancels it, so
/// that an update never sets off after, or alongside, the end.
@MainActor
final class UpdateInFlight {
    private var current: Task<Void, any Error>?

    func send(_ work: @escaping @MainActor @Sendable () async throws -> Void) async throws {
        let task = Task { try await work() }
        current = task
        defer { if current == task { current = nil } }
        try await task.value
    }

    /// Returns once nothing is on its way: it's given `patience`, then cancelled.
    func settle(patience: Duration = .seconds(3)) async {
        guard let task = current else { return }
        let timer = Task {
            try await Task.sleep(for: patience)
            task.cancel()
        }
        _ = await task.result
        timer.cancel()
    }
}
