import SwiftUI

/// First launch: what it does, privacy, and what will be asked for and why. Three short screens.
struct IntroView: View {
    @Environment(Welcome.self) private var welcome
    @State private var page = 0
    private let lastPage = 2

    var body: some View {
        VStack(spacing: 16) {
            TabView(selection: $page) {
                IntroPage(symbol: "clock.badge.checkmark", title: "Know when they'll be home",
                          text: "Set off, tap Go, and the people you live with see when you'll arrive. It keeps itself up to date.")
                    .tag(0)
                IntroPage(symbol: "lock.iphone", title: "Your location stays private",
                          text: "Where you are never goes to the others or to our server: they see only where you're heading, how, and when you'll arrive.")
                    .tag(1)
                PermissionsPage().tag(2)
            }
            .tabViewStyle(.page(indexDisplayMode: .always))
            .indexViewStyle(.page(backgroundDisplayMode: .always))

            Button {
                if page < lastPage { withAnimation { page += 1 } } else { finish() }
            } label: {
                Text(page < lastPage ? "Next" : "Get started").frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            Button("Skip", action: finish)
                .opacity(page < lastPage ? 1 : 0)
                .disabled(page == lastPage)
        }
        .tint(.kettleTeal)
        .padding(24)
    }

    private func finish() { welcome.shown.introSeen = true }
}

private struct IntroPage: View {
    let symbol: String
    let title: String
    let text: String

    var body: some View {
        ScrollView { // room for large text sizes
            VStack(spacing: 16) {
                Image(systemName: symbol)
                    .font(.system(size: 64))
                    .foregroundStyle(Color.kettleTeal)
                    .padding(.top, 72)
                    .accessibilityHidden(true)
                Text(title).font(.title.bold()).multilineTextAlignment(.center)
                Text(text).multilineTextAlignment(.center).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity)
        }
    }
}

private struct PermissionsPage: View {
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                Text("What we'll ask for")
                    .font(.title.bold())
                    .frame(maxWidth: .infinity)
                    .padding(.top, 72)
                row("bell.badge", "Notifications", "To show you when someone sets off, and when they'll arrive.")
                row("location", "Location", "Only when you start your first trip, to work out with Apple Maps when you'll arrive. It's used during trips, and stops when you get there.")
                Text("You can say no to either, and change your mind later in Settings.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
        }
    }

    private func row(_ symbol: String, _ title: String, _ why: String) -> some View {
        HStack(alignment: .top, spacing: 16) {
            Image(systemName: symbol).font(.title2).foregroundStyle(Color.kettleTeal).frame(width: 32)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.headline)
                Text(why).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }
}
