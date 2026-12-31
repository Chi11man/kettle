import CoreLocation

/// Finds an address on the map with Apple's geocoder, on the phone. The coordinates stay on the phone.
enum PhoneGeocoder {
    static let find: Geocoder = { address in
        let placemarks = try await CLGeocoder().geocodeAddressString(address)
        guard let coordinate = placemarks.first?.location?.coordinate else { return nil }
        return (latitude: coordinate.latitude, longitude: coordinate.longitude)
    }

    /// The address at a point, to name a place saved from where the phone is. Apple's geocoder, as in Maps.
    static func address(at point: Coordinate) async -> String? { await details(at: point)?.address }

    /// The same, with its parts, for suggesting what the others are told. nil: nothing known there, or offline.
    static func details(at point: Coordinate) async -> (address: String?, parts: PlaceParts)? {
        let location = CLLocation(latitude: point.latitude, longitude: point.longitude)
        guard let found = try? await CLGeocoder().reverseGeocodeLocation(location).first else { return nil }
        let street = [found.subThoroughfare, found.thoroughfare].compactMap { $0 }.joined(separator: " ")
        let lines = [street, found.locality, found.postalCode].compactMap { $0 }.filter { !$0.isEmpty }
        let parts = PlaceParts(street: found.thoroughfare, houseNumber: found.subThoroughfare,
                               area: found.subLocality ?? found.locality, postcode: found.postalCode)
        return (lines.isEmpty ? nil : lines.joined(separator: ", "), parts)
    }
}
