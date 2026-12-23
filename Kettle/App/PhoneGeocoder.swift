import CoreLocation

/// Finds an address on the map with Apple's geocoder, on the phone. The coordinates stay on the phone.
enum PhoneGeocoder {
    static let find: Geocoder = { address in
        let placemarks = try await CLGeocoder().geocodeAddressString(address)
        guard let coordinate = placemarks.first?.location?.coordinate else { return nil }
        return (latitude: coordinate.latitude, longitude: coordinate.longitude)
    }
}
