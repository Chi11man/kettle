import SwiftUI

/// A fresh invite: the code, and a link to share. The link opens the Worker's /join page, whose button opens Kettle.
struct InviteView: View {
    let invite: Invite
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            VStack(spacing: 20) {
                Text(invite.code)
                    .font(.system(size: 40, weight: .semibold, design: .monospaced))
                    .textSelection(.enabled)
                    .accessibilityLabel(invite.code.map(String.init).joined(separator: " "))
                Text("Works once, until \(invite.expiryDate.formatted(date: .abbreviated, time: .shortened)).")
                    .foregroundStyle(.secondary)
                if let link {
                    ShareLink(item: link, subject: Text("Join my household on \(Config.appName)"), message: Text(message)) {
                        Label("Share invite", systemImage: "square.and.arrow.up")
                    }
                    .buttonStyle(.borderedProminent)
                } else {
                    ShareLink(item: message) {
                        Label("Share invite", systemImage: "square.and.arrow.up")
                    }
                    .buttonStyle(.borderedProminent)
                }
                Text("They open the link, or enter the code in \(Config.appName) after signing in.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                Spacer()
            }
            .padding(24)
            .navigationTitle("Invite someone")
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private var link: URL? { session.server.map { InviteCode.shareURL(code: invite.code, server: $0) } }
    private var message: String { "Join my household on \(Config.appName). Code: \(invite.code)" }
}
