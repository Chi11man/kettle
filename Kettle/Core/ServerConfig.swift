import Foundation

/// Where the Kettle Worker is. The address isn't in the public repo: CI writes it into the app's Info.plist
/// (key `KettleServerURL`) from the `KETTLE_SERVER_URL` variable. See docs/ios-build.md.
enum ServerConfig {
    static let infoPlistKey = "KettleServerURL"

    /// The Worker's address from this build's Info.plist, or nil if the build doesn't have one.
    static var baseURL: URL? {
        baseURL(from: Bundle.main.object(forInfoDictionaryKey: infoPlistKey) as? String)
    }

    /// Accepts only an https address with a host and no query or fragment; drops trailing slashes.
    static func baseURL(from string: String?) -> URL? {
        guard var text = string?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
        while text.hasSuffix("/") { text.removeLast() }
        guard let url = URL(string: text), url.scheme == "https",
              let host = url.host(), !host.isEmpty,
              url.query == nil, url.fragment == nil else { return nil }
        return url
    }
}
