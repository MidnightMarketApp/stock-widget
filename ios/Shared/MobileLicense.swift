import Foundation
import Security

// Shared by the app and its widgets. The existing App Group is also a
// Keychain access group. Store only the account ID in group preferences.
private final class LicenseNoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

enum MobileLicense {
    private static let owner = "kv-mm-license-owner"
    private static let endpoint = URL(string: "https://lxgplgqzbvxlfrvazgga.supabase.co/rest/v1/rpc/mm_portal")!
    private static let session = URLSession(configuration: .ephemeral)
    private static let unavailable = ["error":"unavailable"]
    private static let denied = ["error":"denied"]
    private static let wrong = ["error":"wrong_account"]
    private static func rpc(_ args: [String:String]) async throws -> [String:Any] {
        var r = URLRequest(url: endpoint, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12)
        r.httpMethod = "POST"
        r.httpShouldHandleCookies = false
        r.setValue("sb_publishable_WZHTojaHHueihQZ0DY9yzA_7O-lr2sA", forHTTPHeaderField: "apikey")
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.httpBody = try JSONSerialization.data(withJSONObject: ["args":args])
        let (data, response) = try await session.data(for: r, delegate: LicenseNoRedirect())
        guard (response as? HTTPURLResponse)?.statusCode == 200, response.url == endpoint,
              let reply = try JSONSerialization.jsonObject(with: data) as? [String:Any] else { return unavailable }
        return reply
    }
    private static func date(_ value: Any?) -> Date? {
        guard let text = value as? String else { return nil }
        let parser = ISO8601DateFormatter()
        if let d = parser.date(from: text) { return d }
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return parser.date(from: text)
    }
    static func deadline(_ reply: [String:Any]) -> Date? {
        guard reply["error"] == nil, let until = date(reply["sessionEnds"]) else { return nil }
        if reply["expires"] is NSNull { return until }
        guard let expires = date(reply["expires"]) else { return nil }
        return min(until, expires)
    }
    static func widgetAccess() async -> Date? {
        let result = await verify()
        guard let end = deadline(result), end > Date() else { return nil }
        return end
    }
    static func verify(code: String? = nil, key: String? = nil) async -> [String:Any] {
        let previous = Store.defaults.string(forKey: owner)
        let token: String
        var device: String?
        var args: [String:String] = [:]
        do {
            if let code {
                guard code.range(of: #"^MM-D-[A-F0-9]{32}$"#, options: .regularExpression) != nil,
                      (key ?? "").isEmpty || key?.range(of: #"^MM-L-[A-F0-9]{32}$"#, options: .regularExpression) != nil
                else { return ["error":"invalid"] }
                var bytes = [UInt8](repeating: 0, count: 32)
                guard SecRandomCopyBytes(kSecRandomDefault, 32, &bytes) == errSecSuccess else { return unavailable }
                token = bytes.map { String(format:"%02x", $0) }.joined()
                args = ["op":"redeem", "label":"iPhone", "token":token, "code":code, "key":key ?? ""]
            } else {
                guard let saved = try MMLicenseKeychain.read() else { return ["error":"signed_out"] }
                guard let value = try JSONSerialization.jsonObject(with: Data(saved.utf8)) as? [String:String],
                      let uid = value["uid"], uid == previous, let id = value["device"],
                      let secret = value["token"], secret.range(of: #"^[a-f0-9]{64}$"#, options: .regularExpression) != nil
                else { return wrong }
                token = secret
                device = id
                args = ["op":"status", "token":token]
            }
            let result = try await rpc(args)
            if let issue = result["error"] as? String { return ["error":issue] }
            guard let until = deadline(result), until > Date(),
                  let uid = result["uid"] as? String, uid.range(of: #"^[0-9]{15,22}$"#, options: .regularExpression) != nil,
                  let id = result["device"] as? String, UUID(uuidString: id) != nil,
                  let rev = result["rev"] as? Int, rev >= 0 else { return denied }
            if (previous != nil && previous != uid) || (device != nil && device != id) {
                if code != nil { _ = try? await rpc(["op":"logout", "token":token]) }
                return wrong
            }
            if code != nil {
                do {
                    let saved = try JSONSerialization.data(withJSONObject: ["uid":uid, "device":id, "token":token])
                    try MMLicenseKeychain.store(String(decoding: saved, as: UTF8.self))
                    Store.defaults.set(uid, forKey: owner)
                    guard Store.defaults.string(forKey: owner) == uid else { throw MMLicenseKeychain.Failure.locked }
                } catch {
                    _ = try? await rpc(["op":"logout", "token":token])
                    return unavailable
                }
            }
            return result
        } catch { return unavailable }
    }
}

// Tokens and device recovery keys are scoped to this installation.
private enum MMLicenseKeychain {
    static var id: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: Store.groupID + ".license",
         kSecAttrAccessGroup as String: Store.groupID,
         kSecAttrAccount as String: "license-v1"]
    }
    static func read() throws -> String? {
        var q = id
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        let result = SecItemCopyMatching(q as CFDictionary, &value)
        if result == errSecItemNotFound { return nil }
        guard result == errSecSuccess, let data = value as? Data,
              let text = String(data: data, encoding: .utf8) else { throw Failure.locked }
        return text
    }
    enum Failure: Error { case locked }
    static func store(_ value: String?) throws {
        let q = id
        guard let value else {
            let result = SecItemDelete(q as CFDictionary)
            guard result == errSecSuccess || result == errSecItemNotFound else { throw Failure.locked }
            return
        }
        let attrs: [String: Any] = [
            kSecValueData as String: Data(value.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        var result = SecItemUpdate(q as CFDictionary, attrs as CFDictionary)
        if result == errSecItemNotFound {
            result = SecItemAdd(q.merging(attrs) { _,new in new } as CFDictionary, nil)
        }
        guard result == errSecSuccess else { throw Failure.locked }
    }
}
