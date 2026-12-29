import Foundation
import Security

/// What this phone keeps in the Keychain. Readable after the first unlock, so trip updates can use it in the background;
/// never synced to iCloud or restored onto another device.
enum SessionKeychain {
    /// This device's session token (`kt2_…`).
    private static let session = "v2"
    /// Sign-outs the Worker hasn't accepted yet (PendingSignOut).
    private static let signOuts = "v2 signing out"

    static func read() -> String? { data(session).flatMap { String(data: $0, encoding: .utf8) } }
    static func save(_ token: String) throws { try save(Data(token.utf8), as: session) }
    static func delete() { delete(session) }

    static func readSignOuts() -> [PendingSignOut] {
        data(signOuts).flatMap { try? JSONDecoder().decode([PendingSignOut].self, from: $0) } ?? []
    }

    static func save(_ pending: [PendingSignOut]) throws {
        if pending.isEmpty { delete(signOuts) } else { try save(JSONEncoder().encode(pending), as: signOuts) }
    }

    private static func data(_ account: String) -> Data? {
        var query = query(account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess else { return nil }
        return item as? Data
    }

    private static func save(_ data: Data, as account: String) throws {
        delete(account)
        var query = query(account)
        query[kSecValueData as String] = data
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else { throw KeychainError(status: status) }
    }

    private static func delete(_ account: String) {
        SecItemDelete(query(account) as CFDictionary)
    }

    private static func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "Kettle session",
         kSecAttrAccount as String: account]
    }
}

struct KeychainError: LocalizedError {
    let status: OSStatus
    var errorDescription: String? { "Couldn't keep the sign-in on this phone (Keychain error \(status))." }
}
