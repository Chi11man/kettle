import Foundation
import Testing

/// The name people see. test/iosProject.test.ts checks that the old one is gone everywhere else.
struct AppNameTests {
    @Test func itsRoadHome() {
        #expect(Config.appName == "Road Home")
        #expect(APIError.unreachable.errorDescription == "Can't reach Road Home. Check your connection and try again.")
    }

    @Test func settingsDirectionsUseTheNameSettingsShows() {
        #expect(LocationHealth.State.refused.note(isTrain: false)?.hasPrefix("Location is off for Road Home,") == true)
    }

    @Test func onlyTheStepsForApplesListMentionTheOldName() {
        let byHand = AccountDeleted(appleDisconnected: false).message
        #expect(byHand.contains("We couldn't disconnect Road Home from your Apple Account."))
        #expect(byHand.hasSuffix("then Sign in with Apple, choose Road Home (it may be listed as Two Sugars), and tap Delete."))
        #expect(AccountDeleted(appleDisconnected: true).message.hasSuffix("Road Home has been disconnected from your Apple Account."))
    }
}
