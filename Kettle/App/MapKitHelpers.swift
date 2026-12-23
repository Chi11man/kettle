import CoreLocation
import MapKit

// MapKit on the phone: journey times and place search. Only Sendable values (numbers, names, Coordinate) leave
// these functions, so callers on the main actor never hold MapKit objects across an await.

extension Coordinate {
    init(_ c: CLLocationCoordinate2D) { self.init(latitude: c.latitude, longitude: c.longitude) }
    var clCoordinate: CLLocationCoordinate2D { CLLocationCoordinate2D(latitude: latitude, longitude: longitude) }
}

extension TravelMode {
    var mapKitType: MKDirectionsTransportType {
        switch self {
        case .drive: .automobile
        case .walk: .walking
        case .transit, .train: .transit
        }
    }
}

enum JourneyTime {
    /// Travel time in seconds from `origin` to `destination` by MapKit, leaving now. nil: MapKit has no answer
    /// (no route, no transit data there, or offline).
    static func seconds(from origin: Coordinate, to destination: Coordinate, mode: TravelMode) async -> Double? {
        let request = MKDirections.Request()
        request.source = MKMapItem(placemark: MKPlacemark(coordinate: origin.clCoordinate))
        request.destination = MKMapItem(placemark: MKPlacemark(coordinate: destination.clCoordinate))
        request.transportType = mode.mapKitType
        request.departureDate = Date()
        guard let response = try? await MKDirections(request: request).calculateETA() else { return nil }
        let seconds = response.expectedTravelTime
        return seconds.isFinite && seconds >= 0 ? seconds : nil
    }
}

/// A search result for "Somewhere else…".
struct PlaceResult: Hashable, Sendable, Identifiable {
    let name: String
    let address: String
    let coordinate: Coordinate
    var id: String { "\(name)|\(coordinate.latitude),\(coordinate.longitude)" }
}

enum PlaceSearch {
    /// Places and addresses matching `query`, nearest `near` first when it's known.
    static func find(_ query: String, near: Coordinate?) async -> [PlaceResult] {
        let request = MKLocalSearch.Request()
        request.naturalLanguageQuery = query
        request.resultTypes = [.address, .pointOfInterest]
        if let near {
            request.region = MKCoordinateRegion(center: near.clCoordinate,
                                                latitudinalMeters: 50_000, longitudinalMeters: 50_000)
        }
        guard let response = try? await MKLocalSearch(request: request).start() else { return [] }
        return response.mapItems.prefix(15).map { item in
            let placemark = item.placemark
            return PlaceResult(name: item.name ?? placemark.title ?? query,
                               address: placemark.title ?? "",
                               coordinate: Coordinate(placemark.coordinate))
        }
    }
}
