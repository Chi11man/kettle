import SwiftUI

/// Which group to share the new trip with.
struct SharingView: View {
    let me: Me
    /// The group selected now. nil: they have to choose.
    let current: () -> String?
    @Binding var selection: SharingSelection

    var body: some View {
        let selected = current()
        List {
            Section {
                ForEach(me.groups) { group in
                    Button { selection.choose(group.id) } label: {
                        HStack {
                            Text(group.name).foregroundStyle(Color.primary)
                            Spacer()
                            if group.id == selected { Image(systemName: "checkmark") }
                        }
                    }
                    .accessibilityAddTraits(group.id == selected ? .isSelected : [])
                }
            } footer: {
                Text("Only this group sees the trip. For a saved place, your choice is remembered on this phone.")
            }
        }
        .navigationTitle("Share with")
    }
}
