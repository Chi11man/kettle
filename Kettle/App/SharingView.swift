import SwiftUI

/// Which groups to share the new trip with.
struct SharingView: View {
    let me: Me
    /// The groups ticked now.
    let current: () -> [String]
    @Binding var selection: SharingSelection

    var body: some View {
        let ticked = current()
        List {
            Section {
                ForEach(me.groups) { group in
                    Button { selection.toggle(group.id, from: ticked) } label: {
                        HStack {
                            Text(group.name).foregroundStyle(Color.primary)
                            Spacer()
                            if ticked.contains(group.id) { Image(systemName: "checkmark") }
                        }
                    }
                    .accessibilityAddTraits(ticked.contains(group.id) ? .isSelected : [])
                }
            } footer: {
                Text("Only the groups you tick see this trip. Nobody is told which ones you've chosen. For a saved place, your choice is remembered on this phone.")
            }
        }
        .navigationTitle("Share with")
    }
}
