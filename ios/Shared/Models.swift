import Foundation
import SwiftUI

// MARK: - Holdings and storage (shared with the widgets through the App Group)

struct Holding: Codable, Identifiable, Hashable {
    var id = UUID()
    var symbol: String
    var shares: Double
    var cost: Double?          // average cost per share

    enum CodingKeys: String, CodingKey { case symbol, shares, cost }
    init(symbol: String, shares: Double, cost: Double? = nil) { self.symbol = symbol.uppercased(); self.shares = shares; self.cost = cost }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        symbol = (try c.decode(String.self, forKey: .symbol)).uppercased()
        shares = (try? c.decode(Double.self, forKey: .shares)) ?? Double((try? c.decode(String.self, forKey: .shares)) ?? "") ?? 0
        cost = (try? c.decode(Double.self, forKey: .cost)) ?? Double((try? c.decode(String.self, forKey: .cost)) ?? "")
    }
}

enum Account: String, Codable, CaseIterable, Identifiable {
    case individual, roth, watch
    var id: String { rawValue }
    var label: String { switch self { case .individual: "Individual"; case .roth: "Roth IRA"; case .watch: "Watchlist" } }
}

struct Portfolio: Codable, Equatable {
    var individual: [Holding] = []
    var roth: [Holding] = []
    var watchlist: [String] = []

    func holdings(_ a: Account?) -> [Holding] {
        switch a { case .individual: individual; case .roth: roth; case .watch: []; case nil: individual + roth }
    }
    var allSymbols: [String] { Array(Set((individual + roth).map(\.symbol) + watchlist)).sorted() }
    static func == (a: Portfolio, b: Portfolio) -> Bool {
        a.individual.map { "\($0.symbol):\($0.shares):\($0.cost ?? -1)" } == b.individual.map { "\($0.symbol):\($0.shares):\($0.cost ?? -1)" } &&
        a.roth.map { "\($0.symbol):\($0.shares):\($0.cost ?? -1)" } == b.roth.map { "\($0.symbol):\($0.shares):\($0.cost ?? -1)" } && a.watchlist == b.watchlist
    }
}

enum Store {
    static var groupID: String { (Bundle.main.object(forInfoDictionaryKey: "APP_GROUP") as? String) ?? "group.midnightmarket.shared" }
    static var defaults: UserDefaults { UserDefaults(suiteName: groupID) ?? .standard }

    static func load() -> Portfolio {
        guard let d = defaults.data(forKey: "portfolio"), let p = try? JSONDecoder().decode(Portfolio.self, from: d) else { return Portfolio() }
        return p
    }
    static func save(_ p: Portfolio) {
        if let d = try? JSONEncoder().encode(p) { defaults.set(d, forKey: "portfolio") }
    }
    // last quotes, so widgets can show something instantly
    static func saveQuotes(_ q: [String: Quote]) { if let d = try? JSONEncoder().encode(q) { defaults.set(d, forKey: "quotes") } }
    static func loadQuotes() -> [String: Quote] {
        guard let d = defaults.data(forKey: "quotes"), let q = try? JSONDecoder().decode([String: Quote].self, from: d) else { return [:] }
        return q
    }
}

// MARK: - Market data (Yahoo Finance chart API, no key needed)

struct Quote: Codable, Hashable {
    var symbol: String
    var name: String
    var price: Double
    var prevClose: Double
    var extPrice: Double?          // pre-market / after-hours price when it differs
    var low52: Double?
    var high52: Double?
    var spark: [Double]            // the latest session's prices (5-minute), then any after-hours / pre-market prices after it
    var at: Date
    var sparkBase: Double? = nil   // the close the chart is measured against when it shows the previous session

    /// the dotted line the chart is drawn against
    var chartBase: Double { sparkBase ?? prevClose }

    var change: Double { price - prevClose }

    /// a fresh quote, keeping the older chart if the fresh one came back without one
    static func merged(_ old: Quote, _ new: Quote) -> Quote {
        if new.spark.count > 1 || old.spark.count < 2 { return new }
        var q = new; q.spark = old.spark; q.sparkBase = old.sparkBase
        return q
    }
    var pct: Double { prevClose == 0 ? 0 : change / prevClose }
}

struct ChartPoint: Identifiable, Hashable { var id: Double { t.timeIntervalSince1970 }; let t: Date; let v: Double }

enum ChartRange: String, CaseIterable, Identifiable {
    case d1 = "1D", w1 = "1W", m1 = "1M", m3 = "3M", y1 = "1Y", y5 = "5Y"
    var id: String { rawValue }
    var query: (range: String, interval: String) {
        switch self {
        case .d1: ("1d", "5m"); case .w1: ("5d", "30m"); case .m1: ("1mo", "1d"); case .m3: ("3mo", "1d"); case .y1: ("1y", "1d"); case .y5: ("5y", "1wk")
        }
    }
}

enum Market {
    private static let session: URLSession = {
        let c = URLSessionConfiguration.default
        c.timeoutIntervalForRequest = 12
        c.httpAdditionalHeaders = ["User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) MidnightMarket"]
        return URLSession(configuration: c)
    }()

    private struct ChartResp: Decodable {
        struct Chart: Decodable { let result: [Result]? }
        struct Result: Decodable { let meta: Meta; let timestamp: [Double]?; let indicators: Ind }
        struct Meta: Decodable {
            let symbol: String; let regularMarketPrice: Double?; let chartPreviousClose: Double?; let previousClose: Double?
            let longName: String?; let shortName: String?; let fiftyTwoWeekHigh: Double?; let fiftyTwoWeekLow: Double?
            let currentTradingPeriod: Periods?
        }
        struct Periods: Decodable { let regular: Period? }
        struct Period: Decodable { let start: Double; let end: Double }
        struct Ind: Decodable { let quote: [Q] }
        struct Q: Decodable { let close: [Double?]? }
        let chart: Chart
    }

    private static func fetchRaw(_ sym: String, range: String, interval: String, prePost: Bool) async throws -> ChartResp.Result {
        let s = sym.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sym
        var host = "https://query1.finance.yahoo.com"
        for attempt in 0..<2 {
            let url = URL(string: "\(host)/v8/finance/chart/\(s)?range=\(range)&interval=\(interval)&includePrePost=\(prePost)")!
            do {
                let (data, _) = try await session.data(from: url)
                if let r = try JSONDecoder().decode(ChartResp.self, from: data).chart.result?.first { return r }
            } catch { if attempt == 1 { throw error } }
            host = "https://query2.finance.yahoo.com"
        }
        throw URLError(.badServerResponse)
    }

    static func quote(_ sym: String) async throws -> Quote {
        let r = try await fetchRaw(sym, range: "1d", interval: "5m", prePost: true)
        let m = r.meta
        let ts = r.timestamp ?? [], closes = r.indicators.quote.first?.close ?? []
        var regular: [Double] = [], lastExt: Double? = nil
        let start = m.currentTradingPeriod?.regular?.start ?? 0, end = m.currentTradingPeriod?.regular?.end ?? .infinity
        for (i, t) in ts.enumerated() {
            guard i < closes.count, let v = closes[i] else { continue }
            if t >= start && t < end { regular.append(v) } else { lastExt = v }
        }
        let price = m.regularMarketPrice ?? regular.last ?? 0
        let prev = m.chartPreviousClose ?? m.previousClose ?? price
        let lastTs = ts.last ?? 0
        let ext = (lastTs >= end || lastTs < start) ? lastExt : nil
        var post: [Double] = []
        for (i, t) in ts.enumerated() where t >= end && i < closes.count { if let v = closes[i] { post.append(v) } }
        var spark: [Double] = regular + post
        var base: Double? = nil
        if regular.count < 2, let last = try? await lastSession(sym) {
            // overnight, pre-market, weekends: keep showing the last trading day (plus anything after it)
            spark = last.values; base = last.base
        }
        return Quote(symbol: sym, name: m.longName ?? m.shortName ?? sym, price: price, prevClose: prev,
                     extPrice: (ext.map { abs($0 - price) > 0.0001 } ?? false) ? ext : nil,
                     low52: m.fiftyTwoWeekLow, high52: m.fiftyTwoWeekHigh, spark: spark, at: Date(), sparkBase: base)
    }

    /// The most recent trading day's 5-minute prices (9:30 AM to 4 PM New York time), followed by the
    /// after-hours and pre-market prices since then, and the close of the trading day before it.
    static func lastSession(_ sym: String) async throws -> (values: [Double], base: Double) {
        let r = try await fetchRaw(sym, range: "5d", interval: "5m", prePost: true)
        let ts = r.timestamp ?? [], closes = r.indicators.quote.first?.close ?? []
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "America/New_York")!
        var days: [Int] = []                       // yyyymmdd of each regular-session day, oldest first
        var regularByDay: [Int: [Double]] = [:]
        for (i, t) in ts.enumerated() {
            guard i < closes.count, let v = closes[i] else { continue }
            let c = cal.dateComponents([.year, .month, .day, .hour, .minute], from: Date(timeIntervalSince1970: t))
            let day: Int = (c.year ?? 0) * 10000 + (c.month ?? 0) * 100 + (c.day ?? 0)
            let mins: Int = (c.hour ?? 0) * 60 + (c.minute ?? 0)
            if mins >= 570 && mins < 960 {
                if regularByDay[day] == nil { days.append(day); regularByDay[day] = [] }
                regularByDay[day]?.append(v)
            }
        }
        guard let lastDay = days.last, let session = regularByDay[lastDay], session.count > 1 else { throw URLError(.cannotParseResponse) }
        var base: Double = session.first ?? 0
        if days.count > 1, let before = regularByDay[days[days.count - 2]]?.last { base = before }
        // after-hours of that day and anything later (the next morning's pre-market)
        var later: [Double] = []
        for (i, t) in ts.enumerated() {
            guard i < closes.count, let v = closes[i] else { continue }
            let c = cal.dateComponents([.year, .month, .day, .hour, .minute], from: Date(timeIntervalSince1970: t))
            let day: Int = (c.year ?? 0) * 10000 + (c.month ?? 0) * 100 + (c.day ?? 0)
            let mins: Int = (c.hour ?? 0) * 60 + (c.minute ?? 0)
            if day == lastDay && mins >= 960 { later.append(v) }
            else if day > lastDay { later.append(v) }
        }
        return (session + later, base)
    }

    static func quotes(_ syms: [String]) async -> [String: Quote] {
        await withTaskGroup(of: Quote?.self) { g in
            for s in syms { g.addTask { try? await quote(s) } }
            var out: [String: Quote] = [:]
            for await q in g { if let q { out[q.symbol] = q } }
            return out
        }
    }

    static func chart(_ sym: String, _ range: ChartRange) async throws -> [ChartPoint] {
        let q = range.query
        let r = try await fetchRaw(sym, range: q.range, interval: q.interval, prePost: false)
        let ts = r.timestamp ?? [], closes = r.indicators.quote.first?.close ?? []
        return ts.enumerated().compactMap { i, t in i < closes.count ? closes[i].map { ChartPoint(t: Date(timeIntervalSince1970: t), v: $0) } : nil }
    }

    /// Whole-portfolio value over a range: today's shares × each stock's price at each time.
    static func portfolioChart(_ holdings: [Holding], _ range: ChartRange) async -> [ChartPoint] {
        let merged = Dictionary(grouping: holdings, by: \.symbol).mapValues { $0.reduce(0) { $0 + $1.shares } }
        let series: [(Double, [ChartPoint])] = await withTaskGroup(of: (Double, [ChartPoint])?.self) { g in
            for (s, sh) in merged { g.addTask { (try? await chart(s, range)).map { (sh, $0) } } }
            var out: [(Double, [ChartPoint])] = []
            for await x in g { if let x { out.append(x) } }
            return out
        }
        guard !series.isEmpty else { return [] }
        let times = Array(Set(series.flatMap { $0.1.map { $0.t } })).sorted()
        var idx = Array(repeating: 0, count: series.count), last = series.map { $0.1.first?.v ?? 0 }
        return times.map { t in
            var v = 0.0
            for k in series.indices {
                let pts = series[k].1
                while idx[k] < pts.count && pts[idx[k]].t <= t { last[k] = pts[idx[k]].v; idx[k] += 1 }
                v += series[k].0 * last[k]
            }
            return ChartPoint(t: t, v: v)
        }
    }
}

// MARK: - Math

struct Totals {
    var value = 0.0, dayChange = 0.0, prevValue = 0.0, gain: Double? = nil, cost = 0.0, extValue: Double? = nil
    var dayPct: Double { prevValue == 0 ? 0 : dayChange / prevValue }
    var gainPct: Double? { guard let gain, cost > 0 else { return nil }; return gain / cost }
    var extChange: Double? { extValue.map { $0 - value } }

    init() {}
    init(_ holdings: [Holding], _ quotes: [String: Quote]) {
        var g = 0.0, anyCost = false, ext = 0.0, anyExt = false
        for h in holdings {
            guard let q = quotes[h.symbol] else { continue }
            value += h.shares * q.price
            prevValue += h.shares * q.prevClose
            ext += h.shares * (q.extPrice ?? q.price)
            if q.extPrice != nil { anyExt = true }
            if let c = h.cost, c > 0 { g += h.shares * (q.price - c); cost += h.shares * c; anyCost = true }
        }
        dayChange = value - prevValue
        gain = anyCost ? g : nil
        extValue = anyExt ? ext : nil
    }
}

enum Fmt {
    static func money(_ v: Double, decimals: Int = 2) -> String {
        let f = NumberFormatter(); f.numberStyle = .currency; f.currencyCode = "USD"; f.maximumFractionDigits = decimals; f.minimumFractionDigits = decimals
        return f.string(from: NSNumber(value: v)) ?? "$\(v)"
    }
    static func signed(_ v: Double) -> String { (v >= 0 ? "+" : "−") + money(abs(v)) }
    static func pct(_ v: Double) -> String { (v >= 0 ? "+" : "−") + String(format: "%.2f%%", abs(v * 100)) }
    static func shares(_ v: Double) -> String { v == v.rounded() ? String(Int(v)) : String(format: "%.4g", v) }
}

extension Color {
    static let up = Color(red: 0, green: 0.784, blue: 0.02)
    static let down = Color(red: 1, green: 0.314, blue: 0)
    static let brand = Color(red: 0.749, green: 0.549, blue: 1)
    static func trend(_ v: Double) -> Color { v >= 0 ? .up : .down }
}

// MARK: - Market session (Eastern time)

enum Session: String {
    case pre = "Pre-Market", open = "Market Open", after = "After Hours", overnight = "Overnight", closed = "Market Closed"
    static var now: Session {
        var cal = Calendar(identifier: .gregorian); cal.timeZone = TimeZone(identifier: "America/New_York")!
        let c = cal.dateComponents([.weekday, .hour, .minute], from: Date())
        let wd = c.weekday ?? 1, m = (c.hour ?? 0) * 60 + (c.minute ?? 0)
        if wd == 7 || (wd == 1 && m < 20 * 60) { return .closed }
        if wd == 6 && m >= 20 * 60 { return .closed }
        switch m { case ..<240: return .overnight; case ..<570: return .pre; case ..<960: return .open; case ..<1200: return .after; default: return .overnight }
    }
}

// MARK: - Importing (Fidelity positions CSV, or the old Scriptable widget's data file)

enum Importer {
    static func parseCSV(_ text: String) -> [[String]] {
        var rows: [[String]] = [], row: [String] = [], cur = "", q = false
        let chars = Array(text.replacingOccurrences(of: "\u{FEFF}", with: ""))
        var i = 0
        while i < chars.count {
            let ch = chars[i]
            if q {
                if ch == "\"" { if i + 1 < chars.count && chars[i + 1] == "\"" { cur.append("\""); i += 1 } else { q = false } }
                else { cur.append(ch) }
            } else if ch == "\"" { q = true }
            else if ch == "," { row.append(cur); cur = "" }
            else if ch == "\n" || ch == "\r\n" { row.append(cur); rows.append(row); row = []; cur = "" }
            else if ch != "\r" { cur.append(ch) }
            i += 1
        }
        if !cur.isEmpty || !row.isEmpty { row.append(cur); rows.append(row) }
        return rows
    }
    private static func num(_ s: String) -> Double? { Double(s.replacingOccurrences(of: "[$,+%\\s]", with: "", options: .regularExpression)) }

    /// Fidelity Positions → Download. Returns holdings split by account (Roth IRA vs everything else).
    static func fidelityPositions(_ text: String) -> (individual: [Holding], roth: [Holding])? {
        let rows = parseCSV(text)
        guard let hi = rows.firstIndex(where: { r in r.contains { $0.trimmingCharacters(in: .whitespaces).lowercased() == "symbol" } && r.contains { $0.lowercased().contains("quantity") } }) else { return nil }
        let head = rows[hi].map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
        func col(_ f: (String) -> Bool) -> Int? { head.firstIndex(where: f) }
        guard let iSym = col({ $0 == "symbol" }), let iQty = col({ $0 == "quantity" }) else { return nil }
        let iAcct = col { $0.hasPrefix("account name") || $0 == "account" }, iCost = col { $0.hasPrefix("average cost basis") }
        var ind: [String: Holding] = [:], roth: [String: Holding] = [:]
        for r in rows.dropFirst(hi + 1) {
            guard r.count > max(iSym, iQty) else { continue }
            let sym = r[iSym].trimmingCharacters(in: .whitespaces).uppercased()
            guard sym.range(of: "^[A-Z][A-Z0-9.\\-]{0,9}$", options: .regularExpression) != nil, !sym.hasSuffix("XX"), let q = num(r[iQty]), q > 0 else { continue }
            let isRoth = iAcct.map { r.count > $0 && r[$0].lowercased().contains("roth") } ?? false
            let cost = iCost.flatMap { r.count > $0 ? num(r[$0]) : nil }
            if isRoth { roth[sym] = Holding(symbol: sym, shares: (roth[sym]?.shares ?? 0) + q, cost: cost) }
            else { ind[sym] = Holding(symbol: sym, shares: (ind[sym]?.shares ?? 0) + q, cost: cost) }
        }
        if ind.isEmpty && roth.isEmpty { return nil }
        return (ind.values.sorted { $0.symbol < $1.symbol }, roth.values.sorted { $0.symbol < $1.symbol })
    }

    /// The Scriptable widget's stock-widget-data.json (same format as the desktop app).
    static func scriptableData(_ data: Data) -> Portfolio? {
        struct D: Decodable { struct A: Decodable { let individual: [Holding]?; let roth: [Holding]?; let watch: [Holding]? }; let accounts: A?; let watchlist: [String]? }
        guard let d = try? JSONDecoder().decode(D.self, from: data), let a = d.accounts else { return nil }
        return Portfolio(individual: a.individual ?? [], roth: a.roth ?? [], watchlist: d.watchlist ?? (a.watch ?? []).map(\.symbol))
    }
}
