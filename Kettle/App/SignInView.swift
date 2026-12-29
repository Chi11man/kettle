import AuthenticationServices
import SwiftUI

/// Sign in with Apple, with the Worker's nonce flow (docs/households.md): Apple gets the nonce's SHA-256, the
/// Worker gets the raw nonce. Only the name is asked for, never the email.
struct SignInView: View {
    @Environment(Session.self) private var session
    @Environment(\.colorScheme) private var colorScheme
    @State private var nonce: SignInNonce?

    var body: some View {
        VStack(spacing: 16) {
            Spacer()
            Image(systemName: "clock.badge.checkmark")
                .font(.system(size: 56))
                .foregroundStyle(Color.kettleTeal)
            Text(Config.appName)
                .font(.largeTitle.bold())
            Text("Share when you'll arrive with the people you live with.")
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)
            Spacer()
            if session.isBusy {
                ProgressView()
            }
            SignInWithAppleButton(.signIn) { request in
                let fresh = SignInNonce.make()
                nonce = fresh
                request.requestedScopes = [.fullName]
                request.nonce = fresh.hashed
            } onCompletion: { result in
                handle(result)
            }
            .signInWithAppleButtonStyle(colorScheme == .dark ? .white : .black)
            .frame(height: 50)
            .disabled(session.isBusy)
            if !session.signOuts.isEmpty {
                Text("You're signed out on this phone. The server hasn't been told yet: that happens by itself when there's a connection.")
                    .font(.footnote)
                    .multilineTextAlignment(.center)
                    .foregroundStyle(Color.kettleAmber)
            }
            Text("\(Config.appName) uses your first name, never your email.")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
        .padding(24)
    }

    private func handle(_ result: Result<ASAuthorization, any Error>) {
        switch result {
        case .success(let authorization):
            guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
                  let tokenData = credential.identityToken,
                  let identityToken = String(data: tokenData, encoding: .utf8),
                  let nonce else {
                session.errorMessage = "Sign in with Apple didn't finish. Try again."
                return
            }
            let givenName = credential.fullName?.givenName
            Task { await session.signIn(identityToken: identityToken, nonce: nonce.raw, appleGivenName: givenName) }
        case .failure(let error):
            if (error as? ASAuthorizationError)?.code == .canceled { return }
            session.errorMessage = "Sign in with Apple didn't work. \(error.localizedDescription)"
        }
    }
}
