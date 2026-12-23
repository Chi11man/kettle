import Foundation
import Testing

@Suite("Sign in with Apple: nonce and names")
struct SignInTests {
    @Test func theHashIsLowercaseSHA256HexOfTheRawNonce() {
        // The standard SHA-256 test vector, and what the Worker computes (src/v2/crypto.ts).
        #expect(SignInNonce.sha256Hex("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        let nonce = SignInNonce(raw: "abc")
        #expect(nonce.hashed == SignInNonce.sha256Hex("abc"))
    }

    @Test func rawNoncesAreRandomURLSafeAndTheLengthTheWorkerAccepts() {
        let a = SignInNonce.make(), b = SignInNonce.make()
        #expect(a != b)
        #expect(a.raw.count == 43) // 32 random bytes, base64url, no padding; the Worker takes 16–256
        #expect(a.raw.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" })
        #expect(a.hashed.count == 64)
    }

    @Test func namesFollowTheWorkersRules() {
        #expect(DisplayName.clean("  Sam ") == "Sam")
        #expect(DisplayName.clean("   ") == nil)
        #expect(DisplayName.clean(String(repeating: "x", count: 30)) != nil)
        #expect(DisplayName.clean(String(repeating: "x", count: 31)) == nil)
        // Counted in code points, as the Worker counts them: 👨‍👩‍👧 is 1 character but 5 code points: 7 of them are 35.
        #expect(DisplayName.clean(String(repeating: "👨‍👩‍👧", count: 7)) == nil)
    }

    @Test func theServerAddressMustBeHTTPS() {
        #expect(ServerConfig.baseURL(from: "https://kettle.example/")?.absoluteString == "https://kettle.example")
        #expect(ServerConfig.baseURL(from: " https://kettle.example ")?.absoluteString == "https://kettle.example")
        #expect(ServerConfig.baseURL(from: "http://kettle.example") == nil)
        #expect(ServerConfig.baseURL(from: "https://kettle.example/?x=1") == nil)
        #expect(ServerConfig.baseURL(from: "") == nil)
        #expect(ServerConfig.baseURL(from: nil) == nil)
        #expect(ServerConfig.baseURL(from: "$(KETTLE_SERVER_URL)") == nil)
    }
}

@Suite("Invite codes and links")
struct InviteCodeTests {
    @Test func sameAlphabetAsTheWorker() {
        #expect(InviteCode.alphabet == "23456789ABCDEFGHJKMNPQRSTUVWXYZ")
    }

    @Test func caseSpacesAndDashesDontMatter() {
        #expect(InviteCode.normalise("k7pq m2xd") == "K7PQ-M2XD")
        #expect(InviteCode.normalise("K7PQ-M2XD") == "K7PQ-M2XD")
        #expect(InviteCode.normalise("k7pqm2xd") == "K7PQ-M2XD")
    }

    @Test func refusesWhatCantBeACode() {
        #expect(InviteCode.normalise("K7PQ-M2X") == nil)     // too short
        #expect(InviteCode.normalise("K7PQ-M2XDD") == nil)   // too long
        #expect(InviteCode.normalise("K0PQ-M2XD") == nil)    // 0 isn't used (looks like O)
        #expect(InviteCode.normalise("KIPQ-M2XD") == nil)    // nor I, L, O, 1
        #expect(InviteCode.normalise("") == nil)
    }

    @Test func findsTheCodeInLinksAndSharedMessages() {
        #expect(InviteCode.extract(from: "https://kettle.example/join/K7PQ-M2XD") == "K7PQ-M2XD")
        #expect(InviteCode.extract(from: "com.example.kettle://join?code=k7pq-m2xd") == "K7PQ-M2XD")
        let message = "Join my household on Kettle: https://kettle.example/join/K7PQ-M2XD. Or enter K7PQ-M2XD."
        #expect(InviteCode.extract(from: message) == "K7PQ-M2XD")
        #expect(InviteCode.extract(from: "Use code K7PQ-M2XD please") == "K7PQ-M2XD")
    }

    @Test func doesntMistakeOrdinaryWordsOrOtherLinksForCodes() {
        #expect(InviteCode.extract(from: "a STRANGER here") == nil) // 8 letters, all in the alphabet
        #expect(InviteCode.extract(from: "https://kettle.example/go") == nil)
        #expect(InviteCode.extract(from: "https://kettle.example/join/NOT-A-CODE") == nil)
        #expect(InviteCode.fromURL(URL(string: "com.example.kettle://other?code=K7PQ-M2XD")!) == nil)
    }

    @Test func theSharedLinkIsTheWorkersJoinPage() {
        let url = InviteCode.shareURL(code: "K7PQ-M2XD", server: URL(string: "https://kettle.example")!)
        #expect(url.absoluteString == "https://kettle.example/join/K7PQ-M2XD")
        #expect(InviteCode.fromURL(url) == "K7PQ-M2XD")
    }
}
