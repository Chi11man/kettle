import Foundation

/// Finds the place in a copied link. Only a short link goes online, and only as far as where it redirects to: the full link
/// is read from its text, and no page is ever loaded, so a consent or sign-in page is where it stops. The link and what's
/// found are never logged or kept.
struct MapLinkFollower: Sendable {
    /// Where one address redirects to. nil: it doesn't.
    typealias Hop = @Sendable (URL) async throws -> String?

    static let maxHops = 3
    static let timeout: TimeInterval = 5

    var hop: Hop = MapLinkFollower.privately

    func read(_ text: String) async -> MapLink.Reading {
        guard var url = MapLink.find(in: text) else { return .unreadable }
        for hops in 0...Self.maxHops {
            guard case .short(let link) = MapLink.read(url) else { return MapLink.read(url) }
            guard hops < Self.maxHops, let location = try? await hop(link),
                  let next = URL(string: location, relativeTo: link).flatMap(MapLink.accepted) else { return .unreadable }
            url = next
        }
        return .unreadable
    }

    /// One request in a session of its own: no cookies, cache or saved sign-ins, and it doesn't follow the redirect itself.
    static let privately: Hop = { url in
        let settings = URLSessionConfiguration.ephemeral
        settings.httpCookieAcceptPolicy = .never
        settings.httpShouldSetCookies = false
        settings.httpCookieStorage = nil
        settings.urlCache = nil
        settings.urlCredentialStorage = nil
        settings.timeoutIntervalForRequest = timeout
        settings.timeoutIntervalForResource = timeout
        let session = URLSession(configuration: settings, delegate: StayPut(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let (_, response) = try await session.bytes(from: url) // the headers are enough
        guard let http = response as? HTTPURLResponse, (300..<400).contains(http.statusCode) else { return nil }
        return http.value(forHTTPHeaderField: "Location")
    }

    private final class StayPut: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }
}
