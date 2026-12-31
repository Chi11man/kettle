import CoreLocation
import MapKit

// MapKit on the phone: journey times and place search. Only Sendable values (numbers, names, Coordinate) leave
// these functions, so callers on the main actor never hold MapKit objects across an await.

extension Coordinate {
    init(_ c: CLLocationCoordinate2D) { self.init(latitude: c.latitude, longitude: c.longitude) }
    var clCoordinate: CLLocationCoordinate2D { CLLocationCoordinate2D(latitude: latitude, longitude: longitude) }
}

extension TravelMode {
    /// nil: a mode this build doesn't know. There's no asking about it, and no other mode's time stands in for it.
    var mapKitType: MKDirectionsTransportType? {
        switch self {
        case .drive: .automobile
        case .walk: .walking
        case .cycle: .cycling // iOS 14 on, by Apple's documentation
        case .transit, .train: .transit
        case .other: nil
        }
    }
}

enum JourneyTime {
    /// Travel time in seconds from `origin` to `destination` by MapKit, leaving now. nil: MapKit has no answer
    /// (no route, no transit data there, or offline).
    static func seconds(from origin: Coordinate, to destination: Coordinate, mode: TravelMode) async -> Double? {
        await answer(from: origin, to: destination, mode: mode).seconds
    }

    static func answer(from origin: Coordinate, to destination: Coordinate, mode: TravelMode) async -> RouteAnswer {
        guard let type = mode.mapKitType else { return .noRoute }
        let request = MKDirections.Request()
        request.source = MKMapItem(placemark: MKPlacemark(coordinate: origin.clCoordinate))
        request.destination = MKMapItem(placemark: MKPlacemark(coordinate: destination.clCoordinate))
        request.transportType = type
        request.departureDate = Date()
        do {
            let seconds = try await MKDirections(request: request).calculateETA().expectedTravelTime
            return seconds.isFinite && seconds >= 0 ? .seconds(seconds) : .noRoute
        } catch let error as MKError where error.code == .directionsNotFound || error.code == .placemarkNotFound {
            return .noRoute
        } catch {
            return .unavailable
        }
    }
}

extension PlaceResult {
    /// `title`: what the person tapped, for when Apple Maps gives no name.
    init(_ item: MKMapItem, title: String) {
        let mark = item.placemark
        self.init(name: item.name ?? title, address: mark.title ?? title, coordinate: Coordinate(mark.coordinate),
                  parts: PlaceParts(business: item.pointOfInterestCategory == nil ? nil : item.name,
                                    street: mark.thoroughfare, houseNumber: mark.subThoroughfare,
                                    area: mark.subLocality ?? mark.locality, postcode: mark.postalCode))
    }
}
