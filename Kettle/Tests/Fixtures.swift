import Foundation

/// fixtures/trip-math.json (repo root): generated from the Worker's src/tripMath.ts, so the Swift and
/// TypeScript window maths are held to the same expected values.
struct TripMathFixtures: Decodable {
    struct Road: Decodable { let name: String; let mode: TravelMode; let eta: Double; let remaining: Double; let etaEarly: Double; let etaLate: Double }
    struct Train: Decodable { let name: String; let expectedArrival: Double; let lastLeg: Double; let cancelled: Bool; let etaEarly: Double?; let etaLate: Double? }
    struct Format: Decodable { let name: String; let etaEarly: Double; let etaLate: Double; let window: String }
    let road: [Road]
    let train: [Train]
    let format: [Format]

    static let shared: TripMathFixtures = {
        do {
            return try JSONDecoder().decode(TripMathFixtures.self, from: Data(contentsOf: url()))
        } catch {
            fatalError("Can't load trip-math.json: \(error)")
        }
    }()

    private static func url() -> URL {
        #if SWIFT_PACKAGE
        // Local check with `swift test`: read it from the repo.
        return URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("fixtures/trip-math.json")
        #else
        // Xcode: copied into the test bundle as a resource (see project.yml).
        guard let url = Bundle(for: BundleToken.self).url(forResource: "trip-math", withExtension: "json") else {
            fatalError("trip-math.json is missing from the test bundle")
        }
        return url
        #endif
    }
}

private final class BundleToken {}
