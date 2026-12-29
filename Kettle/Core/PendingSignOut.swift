import Foundation

/// A sign-out the Worker hasn't accepted yet. The phone is signed out at once; this is what's still to be sent, tried again
/// until it is. Until then the Worker may go on sending this phone other people's trips, so the app takes them off it.
/// Kept in the Keychain, because of the token.
struct PendingSignOut: Codable, Equatable, Sendable {
    let token: String
    let userId: String
    let deviceId: String
    /// The trip that was under way, and how it ended.
    var finish: SavedFinish?

    /// Sends what's left. nil: all done. `signedInAgain`: the same person is back on this phone, which has registered it
    /// for their trips again, so that's left alone.
    func send(with api: KettleAPI, signedInAgain: Bool) async -> PendingSignOut? {
        var api = api
        api.token = token
        var left = self
        do {
            if let finish {
                try await Self.unlessRefused {
                    if finish.how == .arrived { try await api.arrived(leftAt: finish.trip) } else { try await api.cancelTrip(leftAt: finish.trip) }
                }
                left.finish = nil
            }
            if !signedInAgain {
                try await Self.unlessRefused { try await api.unregisterPush(device: PushDevice(id: deviceId, env: PushDevice.buildEnv)) }
            }
            try await api.signOut()
            return nil
        } catch APIError.unauthorised {
            return nil // that session is already gone
        } catch {
            return left
        }
    }

    /// Trying again wouldn't change a refusal (that trip is over, say), and it mustn't hold up the sign-out.
    private static func unlessRefused(_ work: () async throws -> Void) async throws {
        do { try await work() } catch where error as? APIError != .unauthorised && !PushRetry.isWorthRetrying(error) {}
    }
}
