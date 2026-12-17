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
    private static func rpc(_ args: [String:Any], chart: Bool = false) async throws -> [String:Any] {
        let endpoint = chart ? Self.endpoint.deletingLastPathComponent().appendingPathComponent("mm_chart") : Self.endpoint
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

    // Bind both chart operations to the exact device verified by this screen.
    // Only the derived chart key and proof may cross the credentials bridge.
    private static func hex64(_ text: String) -> Bool {
        text.utf8.count == 64 && text.range(of: #"^[0-9a-f]{64}$"#, options: .regularExpression) != nil
    }
    private static func chartToken(_ uid: String, _ device: String) throws -> String? {
        guard uid.range(of: #"\A[0-9]{15,22}\z"#, options: .regularExpression) != nil,
              Store.defaults.string(forKey: owner) == uid, UUID(uuidString: device) != nil,
              let saved = try MMLicenseKeychain.read(),
              let grant = try JSONSerialization.jsonObject(with: Data(saved.utf8)) as? [String:String],
              grant["uid"] == uid, grant["device"] == device,
              let token = grant["token"], hex64(token) else { return nil }
        return token
    }
    static func chartCredentials(_ m: [String:Any], uid: String, device: String) -> [String:Any] {
        do {
            guard try chartToken(uid, device) != nil else { return denied }
            let fields = Set(m.keys)
            if fields == ["op","uid"] {
                guard let saved = try MMLicenseKeychain.read(chartFor: uid) else { return [:] }
                guard let pair = try JSONSerialization.jsonObject(with: Data(saved.utf8)) as? [String:String],
                      pair["uid"] == uid, let key = pair["key"], hex64(key),
                      let proof = pair["proof"], hex64(proof) else { return unavailable }
                return ["key":key, "proof":proof]
            }
            if fields == ["op","uid","forget"], let flag = m["forget"] as? NSNumber,
               CFGetTypeID(flag) == CFBooleanGetTypeID(), flag.boolValue {
                try MMLicenseKeychain.store(nil, chartFor: uid)
            } else if fields == ["op","uid","key","proof"], let key = m["key"] as? String, hex64(key),
                      let proof = m["proof"] as? String, hex64(proof) {
                let pair = try JSONSerialization.data(withJSONObject: ["uid":uid,"key":key,"proof":proof])
                try MMLicenseKeychain.store(String(decoding: pair, as: UTF8.self), chartFor: uid)
            } else { return ["error":"invalid"] }
            return ["ok":true]
        } catch { return unavailable }
    }
    private static func revision(_ value: Any?) -> Int? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              let n = value as? Int, n >= 0, n <= 9_007_199_254_740_991 else { return nil }
        return n
    }
    private static func chartEnvelope(_ value: Any?) -> String? {
        guard let text = value as? String, (52...524288).contains(text.utf8.count),
              text.utf8.count % 4 == 0,
              text.range(of: #"^c1\.[0-9a-f]{24}\."#, options: .regularExpression) != nil,
              Data(base64Encoded: String(text.dropFirst(28))) != nil else { return nil }
        return text
    }
    static func chartRpc(_ args: [String:Any], uid: String, device: String, until: Date) async -> [String:Any] {
        let invalid = ["error":"invalid"]
        guard let op = args["op"] as? String, op == "read" || op == "save",
              let base = revision(args["base"]), let portfolio = revision(args["portfolio"]),
              portfolio > 0, portfolio <= 2_147_483_647,
              let proof = args["proof"] as? String, hex64(proof) else { return invalid }
        var payload: [String:Any] = ["op":op, "base":base, "portfolio":portfolio, "proof":proof]
        if op == "save" {
            guard let sealed = chartEnvelope(args["sealed"]) else { return invalid }
            payload["sealed"] = sealed
        }
        guard Set(args.keys) == Set(payload.keys) else { return invalid }
        do {
            guard let token = try chartToken(uid, device), until > Date() else { return denied }
            payload["token"] = token
            let response = try await rpc(payload, chart: true)
            guard try chartToken(uid, device) == token else { return denied }
            if let error = response["error"] as? String {
                return ["error":["invalid","denied","conflict"].contains(error) ? error : "unavailable"]
            }
            guard response["uid"] as? String == uid, response["device"] as? String == device,
                  let rev = revision(response["rev"]), rev >= base,
                  op != "save" || rev == base + 1 else { return unavailable }
            var result: [String:Any] = ["uid":uid, "device":device, "rev":rev]
            if op == "read" && rev > base {
                guard let sealed = chartEnvelope(response["sealed"]) else { return unavailable }
                result["sealed"] = sealed
            }
            return result
        } catch { return unavailable }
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
    private static func item(_ uid: String?) -> [String:Any] {
        guard let uid else { return id }
        return [kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: Store.groupID + ".chart-v1",
                kSecAttrAccount as String: uid]
    }
    static func read(chartFor uid: String? = nil) throws -> String? {
        var q = item(uid)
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
    static func store(_ value: String?, chartFor uid: String? = nil) throws {
        let q = item(uid)
        guard let value else {
            let result = SecItemDelete(q as CFDictionary)
            guard result == errSecSuccess || result == errSecItemNotFound else { throw Failure.locked }
            return
        }
        let attrs: [String: Any] = [
            kSecValueData as String: Data(value.utf8),
            kSecAttrAccessible as String: uid == nil ? kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly : kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        var result = SecItemUpdate(q as CFDictionary, attrs as CFDictionary)
        if result == errSecItemNotFound {
            result = SecItemAdd(q.merging(attrs) { _,new in new } as CFDictionary, nil)
        }
        guard result == errSecSuccess else { throw Failure.locked }
    }
}
