import SwiftUI
import WidgetKit

/// The extension holds only Live Activities (the others' trips, and the traveller's own): per the v2 decisions there are no Home or Lock Screen widgets.
@main
struct KettleWidgetsBundle: WidgetBundle {
    var body: some Widget {
        KettleLiveActivity()
        MyTripLiveActivity()
    }
}
