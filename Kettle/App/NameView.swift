import SwiftUI

/// A new account when Apple gave no name (it does only the first time someone uses Sign in with Apple here).
struct NameView: View {
    @Environment(Session.self) private var session
    @State private var name = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("First name", text: $name)
                        .textContentType(.givenName)
                        .submitLabel(.done)
                        .onSubmit(save)
                } footer: {
                    Text("What people in your household see, as in “\(previewName) · Home 18:40–18:55”.")
                }
                Section {
                    Button("Continue", action: save)
                        .disabled(DisplayName.clean(name) == nil || session.isBusy)
                }
            }
            .navigationTitle("Your name")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { session.cancelSignIn() }
                }
            }
        }
    }

    private var previewName: String { DisplayName.clean(name) ?? "Sam" }

    private func save() {
        guard let clean = DisplayName.clean(name) else { return }
        Task { await session.finishSignIn(displayName: clean) }
    }
}
