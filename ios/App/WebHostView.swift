import SwiftUI
import WebKit
import UniformTypeIdentifiers
import UserNotifications
import WidgetKit

/// Runs the PC widget's own screens (ios/Web/index.html, built from the desktop source) and answers their requests natively.
struct WebHostView: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> WebHostController { WebHostController() }
    func updateUIViewController(_ vc: WebHostController, context: Context) {}
}

final class WebHostController: UIViewController, WKScriptMessageHandlerWithReply, UIDocumentPickerDelegate, WKNavigationDelegate {
    private var web: WKWebView!
    private var accessUntil = Date.distantPast
    private var accessUID: String?
    private var accessDevice: String?
    private var currentScreen: URL?
    private var pickReply: ((Any?, String?) -> Void)?
    private var widgetTimer: Timer?
    private static let remoteBase = "https://raw.githubusercontent.com/MidnightMarketApp/stock-widget/main/ios/Web/"

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        let cfg = WKWebViewConfiguration()
        cfg.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "native")
        cfg.preferences.javaScriptCanOpenWindowsAutomatically = false
        web = WKWebView(frame: view.bounds, configuration: cfg)
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.isOpaque = false
        web.backgroundColor = .black
        web.scrollView.backgroundColor = .black
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        web.navigationDelegate = self
        view.addSubview(web)
        loadScreens()
        Task { await Self.fetchNewerScreens() }
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            WidgetCenter.shared.reloadAllTimelines()
        }
    }

    // MARK: screens: bundled copy, or a newer one downloaded from GitHub (so PC updates reach the phone without reinstalling)
    private static var updatesDir: URL {
        let d = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("screens", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }
    private static func version(_ url: URL?) -> Int {
        guard let url, let s = try? String(contentsOf: url) else { return 0 }
        return Int(s.trimmingCharacters(in: .whitespacesAndNewlines)) ?? 0
    }
    private func loadScreens() {
        let bundled = Bundle.main.url(forResource: "index", withExtension: "html")
        let bundledV = Self.version(Bundle.main.url(forResource: "version", withExtension: "txt"))
        let dl = Self.updatesDir.appendingPathComponent("index.html")
        let dlV = Self.version(Self.updatesDir.appendingPathComponent("version.txt"))
        let url = (dlV > bundledV && FileManager.default.fileExists(atPath: dl.path)) ? dl : bundled
        guard let url else { return }
        accessUntil = .distantPast
        accessUID = nil
        accessDevice = nil
        currentScreen = url.standardizedFileURL
        web.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
    }
    @discardableResult
    static func fetchNewerScreens() async -> Bool {
        guard let vURL = URL(string: remoteBase + "version.txt"), let hURL = URL(string: remoteBase + "index.html") else { return false }
        guard let (vd, _) = try? await URLSession.shared.data(from: vURL),
              let remote = Int(String(decoding: vd, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)) else { return false }
        let have = max(version(updatesDir.appendingPathComponent("version.txt")), version(Bundle.main.url(forResource: "version", withExtension: "txt")))
        guard remote > have, let (hd, resp) = try? await URLSession.shared.data(from: hURL),
              (resp as? HTTPURLResponse)?.statusCode == 200, hd.count > 50_000 else { return false }
        try? hd.write(to: updatesDir.appendingPathComponent("index.html"), options: .atomic)
        try? vd.write(to: updatesDir.appendingPathComponent("version.txt"), options: .atomic)
        return true   // used on next launch
    }

    // links open in Safari, never inside the app
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let u = a.request.url, u.scheme == "http" || u.scheme == "https" { UIApplication.shared.open(u); decisionHandler(.cancel); return }
        decisionHandler(a.request.url?.isFileURL == true ? .allow : .cancel)
    }

    // MARK: bridge
    func userContentController(_ uc: WKUserContentController, didReceive msg: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {

        guard msg.frameInfo.isMainFrame, msg.frameInfo.request.url?.isFileURL == true else { replyHandler(nil, "untrusted frame"); return }
        guard let m = msg.body as? [String: Any], let op = m["op"] as? String else { replyHandler(nil, "bad message"); return }
        if op == "license" {
            let code = m["code"] as? String
            let key = m["key"] as? String
            Task { @MainActor in
                let result = await MobileLicense.verify(code: code, key: key)
                let previous = accessUntil > Date()
                accessUntil = min(MobileLicense.deadline(result) ?? .distantPast, Date().addingTimeInterval(90))
                accessUID = result["uid"] as? String
                accessDevice = result["device"] as? String
                if previous != (accessUntil > Date()) { WidgetCenter.shared.reloadAllTimelines() }
                replyHandler(result, nil)
            }
            return
        }
        guard accessUntil > Date(), m["key"] as? String != "mm-license-owner" else { replyHandler(nil, "license required"); return }

        if op == "chartCredentials" || op == "chartRpc" {
            guard msg.webView === web, let screen = currentScreen,
                  msg.frameInfo.request.url?.standardizedFileURL == screen,
                  let uid = m["uid"] as? String, uid == accessUID, let device = accessDevice
            else { replyHandler(["error":"denied"], nil); return }
            if op == "chartCredentials" {
                replyHandler(MobileLicense.chartCredentials(m, uid: uid, device: device), nil)
                return
            }
            guard Set(m.keys) == ["op","uid","args"], let args = m["args"] as? [String:Any]
            else { replyHandler(["error":"invalid"], nil); return }
            Task { @MainActor in
                guard accessUntil > Date(), accessUID == uid, accessDevice == device, currentScreen == screen
                else { replyHandler(["error":"denied"], nil); return }
                let reply = await MobileLicense.chartRpc(args, uid: uid, device: device, until: accessUntil)
                guard accessUntil > Date(), accessUID == uid, accessDevice == device, currentScreen == screen
                else { replyHandler(["error":"denied"], nil); return }
                replyHandler(reply, nil)
            }
            return
        }


        let d = Store.defaults
        switch op {
        case "load":
            replyHandler(d.string(forKey: "webStore") ?? Self.migrated(), nil)
        case "save":
            if let json = m["json"] as? String { d.set(json, forKey: "webStore"); Self.mirrorForWidgets(json) }
            replyHandler(true, nil)
            widgetTimer?.invalidate()
            widgetTimer = Timer.scheduledTimer(withTimeInterval: 5, repeats: false) { _ in WidgetCenter.shared.reloadAllTimelines() }
        case "fetch":
            Task { replyHandler(await Self.fetch(m), nil) }
        case "pick":
            pickReply = replyHandler
            let types: [UTType] = [.commaSeparatedText, .plainText, .json, .text, .data]
            let p = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: true)
            p.allowsMultipleSelection = (m["multiple"] as? Bool) ?? false
            p.delegate = self
            present(p, animated: true)
        case "notify":
            Self.notify(m["title"] as? String ?? "Midnight Market", m["body"] as? String ?? "")
            replyHandler(true, nil)
        case "kvGet":
            replyHandler(d.string(forKey: "kv-" + (m["key"] as? String ?? "")), nil)
        case "kvSet":
            d.set(m["value"] as? String, forKey: "kv-" + (m["key"] as? String ?? ""))
            replyHandler(true, nil)
        case "version":
            replyHandler(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1.0", nil)
        case "checkUpdates":
            Task { if await Self.fetchNewerScreens() { await MainActor.run { self.loadScreens() } } }
            replyHandler(true, nil)
        default:
            replyHandler(nil, "unknown op " + op)
        }
    }

    func documentPicker(_ c: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        let files: [[String: String]] = urls.compactMap { u in
            let ok = u.startAccessingSecurityScopedResource(); defer { if ok { u.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: u) else { return nil }
            return ["name": u.lastPathComponent, "text": String(decoding: data, as: UTF8.self)]
        }
        pickReply?(files, nil); pickReply = nil
    }
    func documentPickerWasCancelled(_ c: UIDocumentPickerViewController) { pickReply?([], nil); pickReply = nil }

    // MARK: helpers
    private static let session: URLSession = {
        let c = URLSessionConfiguration.default
        c.timeoutIntervalForRequest = 15
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: c)
    }()
    static func fetch(_ m: [String: Any]) async -> [String: Any] {
        guard let s = m["url"] as? String, let url = URL(string: s) else { return ["status": 0, "body": ""] }
        var r = URLRequest(url: url)
        r.httpMethod = m["method"] as? String ?? "GET"
        (m["headers"] as? [String: Any])?.forEach { r.setValue("\($0.value)", forHTTPHeaderField: $0.key) }
        if let b = m["body"] as? String { r.httpBody = Data(b.utf8) }
        guard let (data, resp) = try? await session.data(for: r) else { return ["status": 0, "body": ""] }
        return ["status": (resp as? HTTPURLResponse)?.statusCode ?? 0, "body": String(decoding: data, as: UTF8.self)]
    }

    /// First launch of the new screens: carry over holdings from the earlier iPhone app.
    static func migrated() -> Any {
        let p = Store.load()
        guard !(p.individual.isEmpty && p.roth.isEmpty && p.watchlist.isEmpty) else { return NSNull() }
        func rows(_ h: [Holding]) -> [[String: Any]] { h.map { var r: [String: Any] = ["symbol": $0.symbol, "shares": $0.shares]; if let c = $0.cost { r["cost"] = c }; return r } }
        let obj: [String: Any] = ["accounts": ["individual": rows(p.individual), "roth": rows(p.roth)], "watchlist": p.watchlist]
        guard let d = try? JSONSerialization.data(withJSONObject: obj) else { return NSNull() }
        return String(decoding: d, as: UTF8.self)
    }

    /// Keep the home/lock screen widgets in step with what the app shows.
    static func mirrorForWidgets(_ json: String) {
        guard let o = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any] else { return }
        let acc = o["accounts"] as? [String: Any] ?? [:]
        func list(_ k: String) -> [Holding] {
            (acc[k] as? [[String: Any]] ?? []).compactMap { r in
                guard let s = r["symbol"] as? String else { return nil }
                let sh = (r["shares"] as? Double) ?? Double("\(r["shares"] ?? "")") ?? 0
                let c = (r["cost"] as? Double) ?? Double("\(r["cost"] ?? "")")
                return sh > 0 ? Holding(symbol: s, shares: sh, cost: c) : nil
            }
        }
        let watch = (o["watchlist"] as? [Any] ?? []).compactMap { ($0 as? String) ?? (($0 as? [String: Any])?["symbol"] as? String) }
        Store.save(Portfolio(individual: list("individual"), roth: list("roth"), watchlist: watch))
    }

    static func notify(_ title: String, _ body: String) {
        let c = UNUserNotificationCenter.current()
        c.requestAuthorization(options: [.alert, .sound, .badge]) { ok, _ in
            guard ok else { return }
            let n = UNMutableNotificationContent(); n.title = title; n.body = body; n.sound = .default
            c.add(UNNotificationRequest(identifier: UUID().uuidString, content: n, trigger: nil))
        }
    }
}
