import SwiftUI

/// M0 placeholder: proves the app builds, signs, installs from TestFlight and launches.
struct ContentView: View {
    var body: some View {
        ZStack {
            Color.kettleTeal.ignoresSafeArea()
            Text("Kettle")
                .font(.largeTitle.bold())
                .foregroundStyle(.white)
        }
    }
}

extension Color {
    /// The deep teal ground from the v2 Live Activity look.
    static let kettleTeal = Color(red: 0.06, green: 0.46, blue: 0.43)
}
