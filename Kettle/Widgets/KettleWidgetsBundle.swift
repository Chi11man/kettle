import SwiftUI
import WidgetKit

/// The extension holds only Live Activities (the others' trips, and the traveller's own): by choice there are no Home or Lock Screen widgets.
@main
struct KettleWidgetsBundle: WidgetBundle {
    var body: some Widget {
        KettleLiveActivity()
        MyTripLiveActivity()
    }
}
