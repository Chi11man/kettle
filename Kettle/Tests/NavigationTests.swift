import Foundation
import Testing

@Suite("Navigation: which app opens, and with what")
struct NavigationTests {
    private let place = Coordinate(latitude: 51.4588, longitude: -0.9717)
    private let all: Set<NavigationApp> = [.google, .waze]

    @Test("Directions for each app and mode", arguments: [
        (NavigationApp.google, TravelMode.drive, "comgooglemaps://?saddr=&daddr=51.458800,-0.971700&directionsmode=driving"),
        (.google, .walk, "comgooglemaps://?saddr=&daddr=51.458800,-0.971700&directionsmode=walking"),
        (.google, .transit, "comgooglemaps://?saddr=&daddr=51.458800,-0.971700&directionsmode=transit"),
        (.google, .cycle, "comgooglemaps://?saddr=&daddr=51.458800,-0.971700&directionsmode=bicycling"),
        (.google, .other("hoverboard"), "comgooglemaps://?saddr=&daddr=51.458800,-0.971700"),
        (.apple, .cycle, "https://maps.apple.com/directions?destination=51.458800,-0.971700&mode=cycling"),
        (.apple, .other("hoverboard"), "https://maps.apple.com/directions?destination=51.458800,-0.971700"),
        (.apple, .drive, "https://maps.apple.com/directions?destination=51.458800,-0.971700&mode=driving"),
        (.apple, .walk, "https://maps.apple.com/directions?destination=51.458800,-0.971700&mode=walking"),
        (.apple, .transit, "https://maps.apple.com/directions?destination=51.458800,-0.971700&mode=transit"),
        (.waze, .drive, "waze://?ll=51.458800,-0.971700&navigate=yes"),
    ])
    func links(app: NavigationApp, mode: TravelMode, expected: String) {
        #expect(app.directions(to: place, mode: mode)?.absoluteString == expected)
    }

    @Test("Apple Maps before iOS 18.4", arguments: [(TravelMode.drive, "d"), (.walk, "w"), (.transit, "r")])
    func olderAppleMaps(mode: TravelMode, flag: String) {
        #expect(NavigationApp.apple.directions(to: place, mode: mode, olderMaps: true)?.absoluteString
            == "https://maps.apple.com/?daddr=51.458800,-0.971700&dirflg=\(flag)")
        // Those links can't ask for cycling: Navigator asks MapKit instead, never for another mode.
        #expect(NavigationApp.apple.directions(to: place, mode: .cycle, olderMaps: true) == nil)
    }

    @Test func noLinkWhereAnAppCannotHelp() {
        for app in NavigationApp.allCases { #expect(app.directions(to: place, mode: .train) == nil) }
        #expect(NavigationApp.waze.directions(to: place, mode: .walk) == nil)
        #expect(NavigationApp.waze.directions(to: place, mode: .transit) == nil)
        #expect(NavigationApp.none.directions(to: place, mode: .drive) == nil)
    }

    @Test("A point near zero is still written in plain decimals")
    func smallNumbers() {
        let url = NavigationApp.waze.directions(to: Coordinate(latitude: 51.5, longitude: -0.00001), mode: .drive)
        #expect(url?.absoluteString == "waze://?ll=51.500000,-0.000010&navigate=yes")
    }

    @Test func onlyInstalledAppsAreOffered() {
        #expect(NavigationApp.choices(installed: []) == [.apple, .none])
        #expect(NavigationApp.choices(installed: [.waze]) == [.apple, .waze, .none])
        #expect(NavigationApp.choices(installed: all) == [.google, .apple, .waze, .none])
    }

    @Test("Google Maps unless changed, or Apple Maps where it isn't installed")
    func fallsBack() {
        #expect(NavigationApp.standard == .google)
        #expect(NavigationApp.google.offer(for: .drive, installed: all) == .google)
        #expect(NavigationApp.google.offer(for: .drive, installed: []) == .apple)
        #expect(NavigationApp.waze.offer(for: .drive, installed: [.google]) == .apple)
        #expect(NavigationApp.none.available(installed: []) == .none)
    }

    @Test("Waze only drives; trains and Don't open navigation skip the question")
    func byMode() {
        #expect(NavigationApp.waze.offer(for: .drive, installed: all) == .waze)
        #expect(NavigationApp.waze.offer(for: .walk, installed: all) == .apple)
        #expect(NavigationApp.waze.offer(for: .transit, installed: all) == .apple)
        #expect(NavigationApp.waze.offer(for: .cycle, installed: all) == .apple)
        #expect(NavigationApp.waze.forButton(mode: .cycle, installed: all) == .apple)
        #expect(NavigationApp.waze.directions(to: place, mode: .cycle) == nil)
        for app in NavigationApp.allCases { #expect(app.offer(for: .train, installed: all) == nil) }
        for mode in TravelMode.allCases { #expect(NavigationApp.none.offer(for: mode, installed: all) == nil) }
    }

    @Test("The Navigate button works even with Don't open navigation")
    func button() {
        #expect(NavigationApp.none.forButton(mode: .drive, installed: all) == .google)
        #expect(NavigationApp.none.forButton(mode: .walk, installed: []) == .apple)
        #expect(NavigationApp.waze.forButton(mode: .drive, installed: all) == .waze)
        #expect(NavigationApp.waze.forButton(mode: .walk, installed: all) == .apple)
    }

    @Test("Whatever is chosen, the app picked always has a link to open")
    func alwaysALink() {
        for chosen in NavigationApp.allCases {
            for mode in TravelMode.allCases {
                for installed in [[], [.google], [.waze], all] as [Set<NavigationApp>] {
                    for app in [chosen.offer(for: mode, installed: installed), chosen.forButton(mode: mode, installed: installed)] {
                        guard let app else { continue }
                        #expect(app.directions(to: place, mode: mode) != nil)
                    }
                }
            }
        }
    }
}
