import SwiftUI

/// "Import saved places from the Kettle web app" (docs/households.md, migration step 3). Reads the web app's
/// places once with the household token, finds each address on the map on this phone, and saves them here.
/// The token is used for that one request and not kept; the Worker never sends coordinates.
struct ImportPlacesView: View {
    @Environment(Session.self) private var session
    @Environment(Places.self) private var places
    @Environment(\.dismiss) private var dismiss
    @State private var householdToken = ""
    @State private var working = false
    @State private var outcome: PlaceImport.Outcome?
    /// Shown here: the main screen's alert can't appear over this sheet.
    @State private var failure: String?

    var body: some View {
        NavigationStack {
            Form {
                if let outcome {
                    Section {
                        Text(outcome.imported == 1 ? "Imported 1 place." : "Imported \(outcome.imported) places.")
                        if !outcome.notFound.isEmpty {
                            Text("Not found on the map: \(outcome.notFound.joined(separator: ", ")). They're saved: tap one in Saved places to set its address.")
                                .foregroundStyle(.orange)
                        }
                    }
                } else {
                    if let failure {
                        Section {
                            Text(failure).foregroundStyle(.red)
                        }
                    }
                    Section {
                        SecureField("Household token", text: $householdToken)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    } footer: {
                        Text("The token you pasted into the Kettle web app when you set it up. It's used once for this import and isn't kept.")
                    }
                    Section {
                        Button {
                            Task { await runImport() }
                        } label: {
                            if working {
                                HStack { ProgressView(); Text("Finding places on the map…") }
                            } else {
                                Text("Import")
                            }
                        }
                        .disabled(householdToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || working)
                    } footer: {
                        Text("Places you imported before are updated, not duplicated.")
                    }
                }
            }
            .navigationTitle("Import places")
            .toolbar {
                ToolbarItem(placement: outcome == nil ? .cancellationAction : .confirmationAction) {
                    Button(outcome == nil ? "Cancel" : "Done") { dismiss() }
                }
            }
        }
    }

    private func runImport() async {
        guard let server = session.server else { return }
        let token = householdToken.trimmingCharacters(in: .whitespacesAndNewlines)
        working = true
        failure = nil
        defer {
            working = false
            householdToken = "" // used once, never kept
        }
        do {
            let v1Places = try await KettleAPI(server: server).v1Places(householdToken: token)
            let result = await PlaceImport.run(v1Places, into: places.list, geocode: PhoneGeocoder.find)
            places.replace(with: result.places)
            if let problem = places.problem { failure = problem } else { outcome = result }
        } catch {
            failure = error.localizedDescription
        }
    }
}
