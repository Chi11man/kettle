import SwiftUI
import WidgetKit

/// The extension holds only the Live Activity: per the v2 decisions there are no Home or Lock Screen widgets.
@main
struct KettleWidgetsBundle: WidgetBundle {
    var body: some Widget {
        KettleLiveActivity()
    }
}
