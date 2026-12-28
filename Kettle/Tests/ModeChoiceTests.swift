import Testing

@Suite("Mode on the start screen: a person's choice is never overwritten")
struct ModeChoiceTests {
    @Test("Mode first, then destination", arguments: TravelMode.allCases, TravelMode.allCases)
    func modeThenPlace(chosen: TravelMode, usual: TravelMode) {
        var choice = ModeChoice()
        choice.choose(chosen)
        choice.suggest(usual)
        #expect(choice.mode == chosen)
    }

    @Test("Destination first, then mode", arguments: TravelMode.allCases, TravelMode.allCases)
    func placeThenMode(usual: TravelMode, chosen: TravelMode) {
        var choice = ModeChoice()
        choice.suggest(usual)
        #expect(choice.mode == usual) // untouched so far: the place's usual way
        choice.choose(chosen)
        choice.suggest(.drive) // another place
        #expect(choice.mode == chosen)
    }

    @Test("Picking Drive, which is already showing, is a choice too")
    func choosingTheDefault() {
        var choice = ModeChoice()
        choice.choose(.drive)
        choice.suggest(.walk)
        #expect(choice.mode == .drive)
    }

    @Test("With no choice made, each place suggests its own")
    func suggestions() {
        var choice = ModeChoice()
        #expect(choice.mode == .drive)
        choice.suggest(.walk)
        choice.suggest(.transit)
        #expect(choice.mode == .transit)
    }
}
