import Foundation

/// What to tell someone whose account has just been deleted.
struct AccountDeleted: Equatable, Sendable {
    /// False: Apple couldn't be reached or didn't agree, so the last step is theirs.
    let appleDisconnected: Bool

    var message: String {
        let deleted = "Your account and everything about it on our server have been deleted."
        return appleDisconnected
            ? "\(deleted) \(Config.appName) has been disconnected from your Apple Account."
            : "\(deleted) We couldn't disconnect \(Config.appName) from your Apple Account. To do that, open the Settings app, tap your name, then Sign in with Apple, choose \(Config.appName), and tap Delete."
    }
}
