import CryptoKit
import Foundation

/// Sign in with Apple's replay guard (docs/households.md). Apple gets the SHA-256 (lowercase hex) of a random
/// nonce and puts it in the identity token; the Worker gets the raw nonce, checks the hash and accepts it once.
struct SignInNonce: Sendable, Equatable {
    /// Sent to the Worker with the identity token. 43 base64url characters (the Worker accepts 16–256).
    let raw: String

    /// Put in the Apple request (`ASAuthorizationAppleIDRequest.nonce`).
    var hashed: String { Self.sha256Hex(raw) }

    static func make() -> SignInNonce {
        var generator = SystemRandomNumberGenerator() // cryptographically secure on Apple platforms
        let bytes = (0..<32).map { _ in UInt8.random(in: .min ... .max, using: &generator) }
        return SignInNonce(raw: Data(bytes).base64URLEncodedString())
    }

    static func sha256Hex(_ text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}

extension Data {
    func base64URLEncodedString() -> String {
        base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
