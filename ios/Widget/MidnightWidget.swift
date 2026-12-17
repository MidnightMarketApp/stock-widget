import WidgetKit
import SwiftUI
import AppIntents

// MARK: - Options (long-press the widget → Edit Widget)

enum WAccount: String, AppEnum {
    case both, individual, roth, watch
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Account"
    static var caseDisplayRepresentations: [WAccount: DisplayRepresentation] = [
        .both: "Both accounts", .individual: "Individual", .roth: "Roth IRA", .watch: "Watchlist"]
}

enum WSort: String, AppEnum {
    case movers, value, gainers, losers, az
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Stocks shown"
    static var caseDisplayRepresentations: [WSort: DisplayRepresentation] = [
        .movers: "Biggest movers", .value: "Largest holdings", .gainers: "Top gainers", .losers: "Top losers", .az: "A to Z"]
}

enum WStyle: String, AppEnum {
    case midnight, oled, mood
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Background"
    static var caseDisplayRepresentations: [WStyle: DisplayRepresentation] = [
        .midnight: "Midnight sky", .oled: "OLED black", .mood: "Glow with today's move"]
}

enum WChange: String, AppEnum {
    case percent, dollars
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Show changes as"
    static var caseDisplayRepresentations: [WChange: DisplayRepresentation] = [.percent: "Percent", .dollars: "Dollars"]
}

struct PortfolioIntent: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "Portfolio"
    static var description = IntentDescription("Choose the account, which stocks to list and the look.")
    @Parameter(title: "Account", default: .both) var account: WAccount
    @Parameter(title: "Stocks shown", default: .movers) var sort: WSort
    @Parameter(title: "Background", default: .midnight) var style: WStyle
    @Parameter(title: "Show changes as", default: .percent) var change: WChange
    @Parameter(title: "Today's chart", default: true) var showChart: Bool
}

struct StockIntent: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "Stock"
    static var description = IntentDescription("Follow one stock.")
    @Parameter(title: "Ticker", default: "NVDA") var symbol: String
    @Parameter(title: "Background", default: .midnight) var style: WStyle
}

/// The refresh button on the widget: fetches new prices right away.
struct RefreshPricesIntent: AppIntent {
    static var title: LocalizedStringResource = "Refresh prices"
    func perform() async throws -> some IntentResult {
        guard await MobileLicense.widgetAccess() != nil else { return .result() }
        let p = Store.load(), syms = p.allSymbols
        if !syms.isEmpty {
            var q = Store.loadQuotes()
            q.merge(await Market.quotes(syms)) { Quote.merged($0, $1) }
            Store.saveQuotes(q)
        }
        return .result()
    }
}

// MARK: - Data

struct Entry: TimelineEntry {
    var locked = false
    static func blocked(_ when: Date = .now) -> Entry {
        var e = Entry(date: when, holdings: [], watch: [], quotes: [:])
        e.locked = true
        return e
    }
    let date: Date
    let holdings: [Holding]
    let watch: [String]
    let quotes: [String: Quote]
    var account: WAccount = .both
    var sort: WSort = .movers
    var style: WStyle = .midnight
    var change: WChange = .percent
    var showChart = true

    var totals: Totals { Totals(holdings, quotes) }
    var title: String {
        struct Header: Decodable { let portfolioName: String? }
        guard let raw = Store.defaults.string(forKey: "webStore"),
              let header = try? JSONDecoder().decode(Header.self, from: Data(raw.utf8)),
              let name = header.portfolioName?.trimmingCharacters(in: .whitespacesAndNewlines),
              !name.isEmpty else { return "Midnight Market" }
        return String(name.prefix(40))
    }
    var scope: String {
        switch account { case .both: "Both accounts"; case .individual: "Individual"; case .roth: "Roth IRA"; case .watch: "Watchlist" }
    }
    var balance: Double {
        let t = totals
        return Session.now == .open ? t.value : (t.extValue ?? t.value)
    }
    /// 4 PM close (or the previous close while the market is open)
    var closeLine: String? {
        guard !holdings.isEmpty, holdings.allSatisfy({ (quotes[$0.symbol]?.price ?? 0) > 0 }) else { return nil }
        return Session.now == .open ? "Prev close \(Fmt.money(totals.prevValue))" : "Day close \(Fmt.money(totals.value))"
    }
    var extLine: (String, Double)? {
        let s = Session.now
        guard let x = totals.extChange, s != .open, s != .closed else { return nil }
        return (s == .pre ? "Pre-market" : s == .overnight ? "Overnight" : "After hours", x)
    }
    /// shares held per symbol (both accounts merged)
    var held: [String: Double] {
        var out: [String: Double] = [:]
        for x in holdings { out[x.symbol, default: 0] += x.shares }
        return out
    }
    var rows: [Quote] {
        let syms = account == .watch ? watch : Array(held.keys)
        let qs = Array(Set(syms)).compactMap { quotes[$0] }
        let h = held
        switch sort {
        case .movers: return qs.sorted { abs($0.pct) > abs($1.pct) }
        case .value:
            func worth(_ q: Quote) -> Double { let sh: Double = h[q.symbol] ?? 0; return sh * q.price }
            return qs.sorted { worth($0) > worth($1) }
        case .gainers: return qs.sorted { $0.pct > $1.pct }
        case .losers: return qs.sorted { $0.pct < $1.pct }
        case .az: return qs.sorted { $0.symbol < $1.symbol }
        }
    }
    /// today's value of the whole portfolio (or the average move of the watchlist), from each stock's 5-minute prices
    var daySeries: (values: [Double], base: Double) {
        if account == .watch {
            let qs = rows.filter { $0.spark.count > 1 && $0.chartBase > 0 }
            let n = qs.map(\.spark.count).max() ?? 0
            guard n > 1 else { return ([], 0) }
            var v: [Double] = []
            for i in 0..<n {
                var sum: Double = 0
                for q in qs { let p: Double = q.spark[min(i, q.spark.count - 1)]; sum += p / q.chartBase - 1 }
                v.append(sum / Double(qs.count))
            }
            return (v, 0)
        }
        let h = held, qs = h.keys.compactMap { quotes[$0] }.filter { $0.spark.count > 1 }
        let n = qs.map(\.spark.count).max() ?? 0
        guard n > 1 else { return ([], 0) }
        let charted = Set(qs.map { $0.symbol })
        var others: Double = 0
        for (sym, sh) in h where !charted.contains(sym) { let price: Double = quotes[sym]?.price ?? 0; others += sh * price }
        var base: Double = others
        for q in qs { let sh: Double = h[q.symbol] ?? 0; base += sh * q.chartBase }
        var v: [Double] = []
        for i in 0..<n {
            var total: Double = others
            for q in qs { let sh: Double = h[q.symbol] ?? 0; let p: Double = q.spark[min(i, q.spark.count - 1)]; total += sh * p }
            v.append(total)
        }
        return (v, base)
    }
    func changeText(_ q: Quote) -> String {
        if change == .dollars, account != .watch, let sh = held[q.symbol] { return Fmt.signed(q.change * sh) }
        return Fmt.pct(q.pct)
    }
}

struct Provider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> Entry { Self.sampleEntry() }

    func snapshot(for c: PortfolioIntent, in context: Context) async -> Entry {
        guard await MobileLicense.widgetAccess() != nil else { return .blocked() }
        let p = Store.load()
        if p.individual.isEmpty && p.roth.isEmpty && p.watchlist.isEmpty { return Self.sampleEntry(c) }
        return entry(c, p, Store.loadQuotes())
    }

    func timeline(for c: PortfolioIntent, in context: Context) async -> Timeline<Entry> {
        guard let until = await MobileLicense.widgetAccess() else { return Timeline(entries: [.blocked()], policy: .after(Date().addingTimeInterval(900))) }
        let p = Store.load()
        var quotes = Store.loadQuotes()
        let syms = p.allSymbols
        if !syms.isEmpty {
            let fresh = await Market.quotes(syms)
            if !fresh.isEmpty { quotes.merge(fresh) { Quote.merged($0, $1) }; Store.saveQuotes(quotes) }
        }
        // ask iOS to refresh again soon while markets are moving (iOS decides the final timing)
        let s = Session.now
        let next = Calendar.current.date(byAdding: .minute, value: s == .open ? 10 : s == .closed ? 60 : 20, to: .now)!

        // Provide a lock entry even if iOS postpones the requested refresh.
        guard until > Date() else { return Timeline(entries: [.blocked()], policy: .after(Date().addingTimeInterval(900))) }
        let lockAt = min(until, next.addingTimeInterval(300))
        return Timeline(entries: [entry(c, p, quotes), .blocked(lockAt)], policy: .after(min(next, until)))
    }

    func entry(_ c: PortfolioIntent, _ p: Portfolio, _ q: [String: Quote]) -> Entry {
        let hs: [Holding]
        switch c.account { case .both: hs = p.individual + p.roth; case .individual: hs = p.individual; case .roth: hs = p.roth; case .watch: hs = [] }
        return Entry(date: .now, holdings: hs, watch: p.watchlist, quotes: q, account: c.account, sort: c.sort, style: c.style,
                     change: c.change, showChart: c.showChart)
    }

    static func sampleEntry(_ c: PortfolioIntent? = nil) -> Entry {
        func spark(_ a: Double, _ b: Double, _ wiggle: Double) -> [Double] {
            var out: [Double] = []
            for i in 0..<60 {
                let t: Double = Double(i)
                let line: Double = a + (b - a) * t / 59
                let wave: Double = sin(t / 4) * wiggle
                out.append(line + wave)
            }
            return out
        }
        let q: [String: Quote] = [
            "NVDA": Quote(symbol: "NVDA", name: "NVIDIA", price: 182.5, prevClose: 178.1, low52: 90, high52: 210, spark: spark(178.1, 182.5, 0.9), at: .now),
            "AAPL": Quote(symbol: "AAPL", name: "Apple", price: 231.2, prevClose: 233.0, low52: 180, high52: 259, spark: spark(233, 231.2, 0.7), at: .now),
            "MSFT": Quote(symbol: "MSFT", name: "Microsoft", price: 468.9, prevClose: 465.2, low52: 338, high52: 474, spark: spark(465.2, 468.9, 1.2), at: .now),
            "SOFI": Quote(symbol: "SOFI", name: "SoFi Technologies", price: 13.41, prevClose: 12.97, low52: 7.8, high52: 18.2, spark: spark(12.97, 13.41, 0.06), at: .now),
            "AMZN": Quote(symbol: "AMZN", name: "Amazon", price: 253.3, prevClose: 252.4, low52: 180, high52: 260, spark: spark(252.4, 253.3, 0.8), at: .now)]
        let h = [Holding(symbol: "NVDA", shares: 10, cost: 120), Holding(symbol: "AAPL", shares: 5, cost: 190), Holding(symbol: "MSFT", shares: 2, cost: 400),
                 Holding(symbol: "SOFI", shares: 40, cost: 11), Holding(symbol: "AMZN", shares: 3, cost: 200)]
        var e = Entry(date: .now, holdings: h, watch: ["AAPL", "NVDA"], quotes: q)
        if let c { e.sort = c.sort; e.style = c.style; e.change = c.change; e.showChart = c.showChart }
        return e
    }
}

// MARK: - Look

enum Palette {
    static let up = Color(red: 0.20, green: 0.93, blue: 0.69)
    static let down = Color(red: 1.0, green: 0.455, blue: 0.408)
    static let violet = Color(red: 0.675, green: 0.604, blue: 1.0)
    static let mint = Color(red: 0.486, green: 0.925, blue: 0.827)
    static let ink = Color(red: 0.94, green: 0.96, blue: 1.0)
    static let dim = Color(red: 0.62, green: 0.68, blue: 0.80)
    static func trend(_ v: Double) -> Color { v >= 0 ? up : down }
}

struct WBackground: View {
    let style: WStyle
    var mood: Double = 0
    var body: some View {
        switch style {
        case .oled: Color.black
        case .mood:
            ZStack {
                Color(red: 0.03, green: 0.04, blue: 0.08)
                RadialGradient(colors: [Palette.trend(mood).opacity(0.38), .clear], center: .topTrailing, startRadius: 4, endRadius: 260)
                RadialGradient(colors: [Palette.trend(mood).opacity(0.14), .clear], center: .bottomLeading, startRadius: 4, endRadius: 220)
            }
        case .midnight:
            ZStack {
                LinearGradient(colors: [Color(red: 0.05, green: 0.06, blue: 0.14), Color(red: 0.03, green: 0.04, blue: 0.09)], startPoint: .top, endPoint: .bottom)
                RadialGradient(colors: [Color(red: 0.42, green: 0.36, blue: 0.95).opacity(0.42), .clear], center: UnitPoint(x: 0.85, y: -0.05), startRadius: 2, endRadius: 230)
                RadialGradient(colors: [Color(red: 0.19, green: 0.62, blue: 0.75).opacity(0.18), .clear], center: UnitPoint(x: 0.1, y: 1.0), startRadius: 2, endRadius: 200)
                Stars()
            }
        }
    }
}

/// a few fixed stars (same place every time, so the widget doesn't flicker)
struct Stars: View {
    var body: some View {
        Canvas { ctx, size in
            var seed: UInt64 = 7
            func rnd() -> Double { seed = seed &* 6364136223846793005 &+ 1442695040888963407; return Double(seed >> 33) / Double(1 << 31) }
            for _ in 0..<26 {
                let fx: Double = rnd(), fy: Double = rnd(), fr: Double = rnd(), fo: Double = rnd()
                let x: CGFloat = CGFloat(fx) * size.width
                let y: CGFloat = CGFloat(fy * 0.55) * size.height
                let r: CGFloat = CGFloat(0.4 + fr * 0.9)
                let alpha: Double = 0.25 + fo * 0.45
                ctx.fill(Path(ellipseIn: CGRect(x: x, y: y, width: r, height: r)), with: .color(.white.opacity(alpha)))
            }
        }
    }
}

struct Moon: View {
    var size: CGFloat = 13
    var body: some View {
        Image(systemName: "moon.stars.fill").font(.system(size: size, weight: .semibold))
            .foregroundStyle(LinearGradient(colors: [Palette.violet, Palette.mint], startPoint: .topLeading, endPoint: .bottomTrailing))
    }
}

struct Pill: View {
    let text: String; let v: Double; var size: CGFloat = 11
    var body: some View {
        Text(text).font(.system(size: size, weight: .bold, design: .rounded)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.7)
            .foregroundStyle(Palette.trend(v))
            .padding(.horizontal, 7).padding(.vertical, 3)
            .background(Palette.trend(v).opacity(0.16), in: Capsule())
            .overlay(Capsule().strokeBorder(Palette.trend(v).opacity(0.28), lineWidth: 0.6))
    }
}

struct TickerBadge: View {
    let symbol: String; var size: CGFloat = 26
    var hue: Double {
        var code: Int = 0
        for u in symbol.unicodeScalars { code = (code &* 31 &+ Int(u.value)) % 360 }
        return Double(code) / 360
    }
    var body: some View {
        Text(String(symbol.prefix(symbol.count > 4 ? 3 : 2)))
            .font(.system(size: size * 0.36, weight: .heavy, design: .rounded)).foregroundStyle(.white).minimumScaleFactor(0.6)
            .frame(width: size, height: size)
            .background(LinearGradient(colors: [Color(hue: hue, saturation: 0.55, brightness: 0.62), Color(hue: hue, saturation: 0.6, brightness: 0.40)], startPoint: .topLeading, endPoint: .bottomTrailing),
                        in: RoundedRectangle(cornerRadius: size * 0.3, style: .continuous))
    }
}

struct SparkShape: Shape {
    let values: [Double]; let base: Double; var closed = false
    func path(in r: CGRect) -> Path {
        var p = Path()
        guard values.count > 1 else { return p }
        let lo = min(values.min()!, base), hi = max(values.max()!, base), span = max(hi - lo, 1e-9)
        let last: CGFloat = CGFloat(values.count - 1)
        func pt(_ i: Int) -> CGPoint {
            let fx: CGFloat = CGFloat(i) / last
            let fy: CGFloat = CGFloat((values[i] - lo) / span)
            return CGPoint(x: r.minX + r.width * fx, y: r.maxY - fy * r.height)
        }
        p.move(to: pt(0))
        for i in 1..<values.count { p.addLine(to: pt(i)) }
        if closed { p.addLine(to: CGPoint(x: r.maxX, y: r.maxY)); p.addLine(to: CGPoint(x: r.minX, y: r.maxY)); p.closeSubpath() }
        return p
    }
}

struct Spark: View {
    let values: [Double]; let base: Double; var fill = false; var width: CGFloat = 1.5
    var body: some View {
        let c = Palette.trend((values.last ?? base) - base)
        ZStack {
            if fill { SparkShape(values: values, base: base, closed: true).fill(LinearGradient(colors: [c.opacity(0.32), c.opacity(0)], startPoint: .top, endPoint: .bottom)) }
            BaseLine(values: values, base: base).stroke(Palette.dim.opacity(0.35), style: StrokeStyle(lineWidth: 0.7, dash: [2, 3]))
            SparkShape(values: values, base: base).stroke(c, style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round))
        }
    }
}

struct BaseLine: Shape {
    let values: [Double]; let base: Double
    func path(in r: CGRect) -> Path {
        var p = Path()
        guard values.count > 1 else { return p }
        let lo = min(values.min()!, base), hi = max(values.max()!, base), span = max(hi - lo, 1e-9)
        let fy: CGFloat = CGFloat((base - lo) / span)
        let y: CGFloat = r.maxY - fy * r.height
        p.move(to: CGPoint(x: r.minX, y: y)); p.addLine(to: CGPoint(x: r.maxX, y: y))
        return p
    }
}

// MARK: - Portfolio widget views

struct Header: View {
    let e: Entry
    var body: some View {
        HStack(spacing: 5) {
            Moon()
            Text(e.title).font(.system(size: 12, weight: .bold, design: .rounded)).foregroundStyle(Palette.ink).lineLimit(1)
            Spacer(minLength: 4)
            Button(intent: RefreshPricesIntent()) {
                HStack(spacing: 3) {
                    Text(e.date, style: .time).font(.system(size: 9.5, weight: .medium)).monospacedDigit()
                    Image(systemName: "arrow.clockwise").font(.system(size: 9, weight: .bold))
                }.foregroundStyle(Palette.dim)
            }.buttonStyle(.plain)
        }
    }
}

struct BalanceBlock: View {
    let e: Entry; var size: CGFloat = 28
    var body: some View {
        let t = e.totals
        VStack(alignment: .leading, spacing: 3) {
            if e.account == .watch {
                Text("Watchlist").font(.system(size: size * 0.8, weight: .bold, design: .rounded)).foregroundStyle(Palette.ink)
                Text("\(e.watch.count) stocks · today").font(.system(size: 10.5, weight: .medium)).foregroundStyle(Palette.dim)
            } else {
                Text(Fmt.money(e.balance, decimals: e.balance >= 100_000 ? 0 : 2))
                    .font(.system(size: size, weight: .bold, design: .rounded)).monospacedDigit().foregroundStyle(Palette.ink)
                    .minimumScaleFactor(0.55).lineLimit(1)
                HStack(spacing: 5) {
                    Pill(text: "\(Fmt.signed(t.dayChange))  \(Fmt.pct(t.dayPct))", v: t.dayChange, size: 10.5)
                    if let ext = e.extLine {
                        Text("\(ext.0) \(Fmt.signed(ext.1))").font(.system(size: 9.5, weight: .semibold)).foregroundStyle(Palette.violet).lineLimit(1).minimumScaleFactor(0.7)
                    }
                }
            }
        }
    }
}

struct DayChart: View {
    let e: Entry
    var body: some View {
        let s = e.daySeries
        if s.values.count > 1 {
            Spark(values: s.values, base: s.base, fill: true, width: 1.8)
        } else {
            Text("Loading prices…").font(.system(size: 9.5)).foregroundStyle(Palette.dim)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

struct StockRow: View {
    let e: Entry; let q: Quote; var compact = false
    var body: some View {
        HStack(spacing: 8) {
            if !compact { TickerBadge(symbol: q.symbol, size: 24) }
            VStack(alignment: .leading, spacing: 0) {
                Text(q.symbol).font(.system(size: 12.5, weight: .bold, design: .rounded)).foregroundStyle(Palette.ink).lineLimit(1)
                if !compact { Text(q.name).font(.system(size: 9)).foregroundStyle(Palette.dim).lineLimit(1) }
            }.frame(maxWidth: .infinity, alignment: .leading)
            if q.spark.count > 1 { Spark(values: q.spark, base: q.chartBase, width: 1.2).frame(width: compact ? 34 : 46, height: 16) }
            VStack(alignment: .trailing, spacing: 2) {
                Text(Fmt.money(q.price)).font(.system(size: 11.5, weight: .semibold, design: .rounded)).monospacedDigit().foregroundStyle(Palette.ink).lineLimit(1)
                Pill(text: e.changeText(q), v: q.change, size: 9.5)
            }.frame(minWidth: 62, alignment: .trailing)
        }
    }
}

struct PortfolioView: View {
    @Environment(\.widgetFamily) var family
    let e: Entry
    var body: some View {
        switch family {
        case .systemSmall:
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 4) { Moon(size: 11); Text(e.scope).font(.system(size: 10, weight: .semibold)).foregroundStyle(Palette.dim).lineLimit(1) }
                BalanceBlock(e: e, size: 22)
                if e.showChart { DayChart(e: e) } else {
                    Spacer(minLength: 0)
                    ForEach(e.rows.prefix(2), id: \.symbol) { q in
                        HStack { Text(q.symbol).font(.system(size: 11, weight: .bold, design: .rounded)).foregroundStyle(Palette.ink); Spacer(); Text(e.changeText(q)).font(.system(size: 11, weight: .bold)).foregroundStyle(Palette.trend(q.change)) }
                    }
                }
            }
        case .accessoryRectangular, .accessoryCircular, .accessoryInline:
            LockView(e: e)
        case .systemMedium:
            VStack(alignment: .leading, spacing: 8) {
                Header(e: e)
                HStack(alignment: .top, spacing: 12) {
                    VStack(alignment: .leading, spacing: 6) {
                        BalanceBlock(e: e, size: 24)
                        if e.showChart { DayChart(e: e) } else { Spacer(minLength: 0) }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                    VStack(spacing: 7) {
                        ForEach(e.rows.prefix(3), id: \.symbol) { StockRow(e: e, q: $0, compact: true) }
                        Spacer(minLength: 0)
                    }
                        .frame(maxWidth: .infinity)
                }
            }
        default: // large
            VStack(alignment: .leading, spacing: 9) {
                Header(e: e)
                BalanceBlock(e: e, size: 32)
                if let c = e.closeLine { Text(c).font(.system(size: 10, weight: .medium)).foregroundStyle(Palette.dim) }
                if e.showChart { DayChart(e: e).frame(height: 70) }
                Rectangle().fill(Palette.dim.opacity(0.18)).frame(height: 0.6)
                ForEach(e.rows.prefix(e.showChart ? 4 : 6), id: \.symbol) { StockRow(e: e, q: $0) }
                Spacer(minLength: 0)
            }
        }
    }
}

struct LockView: View {
    @Environment(\.widgetFamily) var family
    let e: Entry
    var body: some View {
        let t = e.totals
        switch family {
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 3) { Image(systemName: "moon.stars.fill"); Text(Fmt.money(e.balance, decimals: 0)) }.font(.headline).widgetAccentable()
                Text("Today \(Fmt.signed(t.dayChange)) (\(Fmt.pct(t.dayPct)))").font(.caption2)
                if let ext = e.extLine { Text("\(ext.0) \(Fmt.signed(ext.1))").font(.caption2) }
                else if let g = t.gain { Text("All time \(Fmt.signed(g))").font(.caption2) }
            }
        case .accessoryCircular:
            Gauge(value: max(-0.05, min(0.05, t.dayPct)), in: -0.05...0.05) {
                Image(systemName: "moon.stars.fill")
            } currentValueLabel: {
                Text(String(format: "%@%.1f", t.dayPct >= 0 ? "+" : "−", abs(t.dayPct * 100))).font(.system(size: 12, weight: .bold)).minimumScaleFactor(0.6)
            }.gaugeStyle(.accessoryCircular)
        default:
            Text("🌙 \(Fmt.money(e.balance, decimals: 0)) \(Fmt.pct(t.dayPct))")
        }
    }
}

struct MidnightWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "MidnightMarket", intent: PortfolioIntent.self, provider: Provider()) { e in
            Group {
                if e.locked { Text("Open Midnight Market to verify your license").font(.caption) }
                else { PortfolioView(e: e) }
            }
            .containerBackground(for: .widget) { WBackground(style: e.style, mood: e.totals.dayChange) }
            .widgetURL(URL(string: "midnightmarket://open"))
        }
        .configurationDisplayName("Portfolio")
        .description("Your balance, today's chart and the stocks you pick. Long-press → Edit Widget for options.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular, .accessoryCircular, .accessoryInline])
    }
}

// MARK: - Single stock widget

struct StockEntry: TimelineEntry {
    var locked = false
    static func blocked(_ when: Date = .now) -> StockEntry {
        var e = StockEntry(date: when, q: nil, symbol: "", shares: 0)
        e.locked = true
        return e
    }
    let date: Date
    let q: Quote?
    let symbol: String
    let shares: Double
    var style: WStyle = .midnight
}

struct StockProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> StockEntry { StockEntry(date: .now, q: Provider.sampleEntry().quotes["NVDA"], symbol: "NVDA", shares: 10) }
    func snapshot(for c: StockIntent, in context: Context) async -> StockEntry {
        guard await MobileLicense.widgetAccess() != nil else { return .blocked() }
        let s = clean(c.symbol)
        let q = Store.loadQuotes()[s] ?? (context.isPreview ? Provider.sampleEntry().quotes["NVDA"] : nil)
        return StockEntry(date: .now, q: q, symbol: s, shares: shares(s), style: c.style)
    }
    func timeline(for c: StockIntent, in context: Context) async -> Timeline<StockEntry> {
        guard let until = await MobileLicense.widgetAccess() else { return Timeline(entries: [.blocked()], policy: .after(Date().addingTimeInterval(900))) }
        let s = clean(c.symbol)
        var q = Store.loadQuotes()[s]
        if let fresh = try? await Market.quote(s) { q = fresh; var all = Store.loadQuotes(); all[s] = fresh; Store.saveQuotes(all) }
        let next = Calendar.current.date(byAdding: .minute, value: Session.now == .open ? 10 : 30, to: .now)!

        // Provide a lock entry even if iOS postpones the requested refresh.
        guard until > Date() else { return Timeline(entries: [.blocked()], policy: .after(Date().addingTimeInterval(900))) }
        let lockAt = min(until, next.addingTimeInterval(300))
        return Timeline(entries: [StockEntry(date: .now, q: q, symbol: s, shares: shares(s), style: c.style), .blocked(lockAt)], policy: .after(min(next, until)))
    }
    func clean(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() }
    func shares(_ s: String) -> Double {
        var total: Double = 0
        for x in Store.load().holdings(nil) where x.symbol == s { total += x.shares }
        return total
    }
}

struct StockView: View {
    @Environment(\.widgetFamily) var family
    let e: StockEntry
    var body: some View {
        if let q = e.q {
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 7) {
                    TickerBadge(symbol: q.symbol, size: 26)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(q.symbol).font(.system(size: 14, weight: .heavy, design: .rounded)).foregroundStyle(Palette.ink)
                        Text(q.name).font(.system(size: 9)).foregroundStyle(Palette.dim).lineLimit(1)
                    }
                }
                Text(Fmt.money(q.price)).font(.system(size: family == .systemSmall ? 22 : 26, weight: .bold, design: .rounded)).monospacedDigit().foregroundStyle(Palette.ink).minimumScaleFactor(0.6).lineLimit(1)
                HStack(spacing: 5) {
                    Pill(text: Fmt.pct(q.pct), v: q.change, size: 10)
                    if let x = q.extPrice, Session.now != .open { Text("\(Session.now == .pre ? "Pre" : "After") \(Fmt.money(x))").font(.system(size: 9.5, weight: .semibold)).foregroundStyle(Palette.violet).lineLimit(1).minimumScaleFactor(0.7) }
                }
                if q.spark.count > 1 { Spark(values: q.spark, base: q.chartBase, fill: true, width: 1.6) } else { Spacer(minLength: 0) }
                if e.shares > 0, family != .systemSmall {
                    Text("You hold \(Fmt.shares(e.shares)) sh · \(Fmt.money(e.shares * q.price)) · today \(Fmt.signed(e.shares * q.change))").font(.system(size: 9.5, weight: .medium)).foregroundStyle(Palette.dim).lineLimit(1).minimumScaleFactor(0.7)
                }
            }
        } else {
            VStack(spacing: 4) {
                Moon(size: 18)
                Text(e.symbol.isEmpty ? "Choose a ticker" : "Loading \(e.symbol)…").font(.system(size: 11, weight: .semibold)).foregroundStyle(Palette.dim)
                Text("Long-press → Edit Widget").font(.system(size: 9)).foregroundStyle(Palette.dim.opacity(0.7))
            }
        }
    }
}

struct MidnightStockWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "MidnightStock", intent: StockIntent.self, provider: StockProvider()) { e in
            Group {
                if e.locked { Text("Open Midnight Market to verify your license").font(.caption) }
                else { StockView(e: e) }
            }
                .containerBackground(for: .widget) { WBackground(style: e.style, mood: e.q?.change ?? 0) }
                .widgetURL(URL(string: "midnightmarket://open"))
        }
        .configurationDisplayName("Stock")
        .description("One stock's price, today's chart and your position.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

@main
struct MidnightWidgets: WidgetBundle {
    var body: some Widget {
        MidnightWidget()
        MidnightStockWidget()
    }
}
