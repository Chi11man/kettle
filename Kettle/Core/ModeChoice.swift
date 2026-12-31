import Foundation

/// How someone is travelling, on the start screen. A saved place suggests its usual mode, but only until the person
/// picks one themselves: after that, choosing (or changing) the place never touches it.
struct ModeChoice: Equatable, Sendable {
    private(set) var mode: TravelMode = .drive
    private(set) var isChosen = false

    mutating func choose(_ mode: TravelMode) {
        self.mode = mode
        isChosen = true
    }

    mutating func suggest(_ usual: TravelMode) {
        if !isChosen, usual.isKnown { mode = usual }
    }
}
