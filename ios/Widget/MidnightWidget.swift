import WidgetKit
import SwiftUI

struct Entry: TimelineEntry {
    let date: Date
    let holdings: [Holding]
    let quotes: [String: Quote]
    var totals: Totals { Totals(holdings, quotes) }
    var title: String {
        struct Header: Decodable { let portfolioName: String? }
        guard let raw = Store.defaults.string(forKey: "webStore"),
              let header = try? JSONDecoder().decode(Header.self, from: Data(raw.utf8)),
              let name = header.portfolioName?.trimmingCharacters(in: .whitespacesAndNewlines),
              !name.isEmpty else { return "Midnight Market" }
        return String(name.prefix(40))
    }
    var balance: Double {
        let t = totals
        return Session.now == .open ? t.value : (t.extValue ?? t.value)
    }
    var close: Double? {
        guard !holdings.isEmpty, holdings.allSatisfy({ (quotes[$0.symbol]?.price ?? 0) > 0 }) else { return nil }
        return Session.now == .open ? totals.prevValue : totals.value
    }
    var movers: [Quote] {
        Array(Set(holdings.map(\.symbol))).compactMap { quotes[$0] }.sorted { abs($0.pct) > abs($1.pct) }
    }
}

struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> Entry { Entry(date: .now, holdings: Self.sample.0, quotes: Self.sample.1) }

    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
        let p = Store.load()
        completion(Entry(date: .now, holdings: p.holdings(nil).isEmpty ? Self.sample.0 : p.holdings(nil), quotes: p.holdings(nil).isEmpty ? Self.sample.1 : Store.loadQuotes()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        Task {
            let p = Store.load(), syms = Array(Set(p.holdings(nil).map(\.symbol)))
            var quotes = Store.loadQuotes()
            if !syms.isEmpty {
                let fresh = await Market.quotes(syms)
                if !fresh.isEmpty { quotes.merge(fresh) { $1 }; Store.saveQuotes(quotes) }
            }
            // ask iOS to refresh again soon while markets are moving (iOS decides the final timing)
            let s = Session.now
            let next = Calendar.current.date(byAdding: .minute, value: s == .open ? 10 : s == .closed ? 60 : 20, to: .now)!
            completion(Timeline(entries: [Entry(date: .now, holdings: p.holdings(nil), quotes: quotes)], policy: .after(next)))
        }
    }

    static let sample: ([Holding], [String: Quote]) = (
        [Holding(symbol: "NVDA", shares: 10, cost: 120), Holding(symbol: "AAPL", shares: 5, cost: 190), Holding(symbol: "MSFT", shares: 2, cost: 400)],
        ["NVDA": Quote(symbol: "NVDA", name: "NVIDIA", price: 182.5, prevClose: 178.1, low52: 90, high52: 210, spark: [178, 179, 181, 180, 182.5], at: .now),
         "AAPL": Quote(symbol: "AAPL", name: "Apple", price: 231.2, prevClose: 233.0, low52: 180, high52: 259, spark: [233, 232, 231, 231.2], at: .now),
         "MSFT": Quote(symbol: "MSFT", name: "Microsoft", price: 468.9, prevClose: 465.2, low52: 338, high52: 474, spark: [465, 466, 468, 468.9], at: .now)]
    )
}

// MARK: - Views

struct TotalBlock: View {
    let e: Entry
    var big = false
    var body: some View {
        let t = e.totals
        VStack(alignment: .leading, spacing: 2) {
            Text("🌙 \(e.title)").font(.system(size: 10, weight: .bold)).foregroundStyle(Color.brand).lineLimit(1)
            Text(Fmt.money(e.balance, decimals: e.balance >= 100_000 ? 0 : 2)).font(.system(size: big ? 26 : 20, weight: .bold, design: .rounded)).minimumScaleFactor(0.6).lineLimit(1)
            if let close = e.close {
                Text("Last close  \(Fmt.money(close))").font(.system(size: 10)).foregroundStyle(.secondary).minimumScaleFactor(0.7).lineLimit(1)
            }
            Text("\(Fmt.signed(t.dayChange)) \(Fmt.pct(t.dayPct))").font(.system(size: 11, weight: .bold)).foregroundStyle(Color.trend(t.dayChange)).minimumScaleFactor(0.7).lineLimit(1)
            if let x = t.extChange, Session.now != .open, Session.now != .closed {
                Text("\(Session.now == .pre ? "Pre" : Session.now == .overnight ? "Night" : "AH") \(Fmt.signed(x))").font(.system(size: 10, weight: .semibold)).foregroundStyle(Color.brand).lineLimit(1)
            }
        }
    }
}

struct MoverRow: View {
    let q: Quote
    var body: some View {
        HStack(spacing: 6) {
            Text(q.symbol).font(.system(size: 12, weight: .bold)).frame(width: 46, alignment: .leading)
            if q.spark.count > 1 { WSpark(values: q.spark, base: q.prevClose).frame(height: 14) } else { Spacer() }
            Text(Fmt.money(q.price)).font(.system(size: 11, weight: .semibold)).monospacedDigit().lineLimit(1).frame(width: 64, alignment: .trailing)
            Text(Fmt.pct(q.pct)).font(.system(size: 10, weight: .bold)).foregroundStyle(.white).lineLimit(1)
                .frame(width: 54).padding(.vertical, 2).background(Color.trend(q.change), in: RoundedRectangle(cornerRadius: 5))
        }
    }
}

struct WSpark: View {
    let values: [Double]; let base: Double
    var body: some View {
        GeometryReader { geo in
            let lo = min(values.min() ?? base, base), hi = max(values.max() ?? base, base), span = max(hi - lo, 0.0001)
            Path { p in
                for (i, v) in values.enumerated() {
                    let pt = CGPoint(x: geo.size.width * CGFloat(i) / CGFloat(max(values.count - 1, 1)), y: geo.size.height - (v - lo) / span * geo.size.height)
                    i == 0 ? p.move(to: pt) : p.addLine(to: pt)
                }
            }.stroke(Color.trend((values.last ?? base) - base), style: StrokeStyle(lineWidth: 1.4, lineJoin: .round))
        }
    }
}

struct WidgetView: View {
    @Environment(\.widgetFamily) var family
    let e: Entry
    var body: some View {
        switch family {
        case .systemSmall:
            VStack(alignment: .leading, spacing: 3) {
                TotalBlock(e: e)
                Spacer(minLength: 0)
                ForEach(e.movers.prefix(2), id: \.symbol) { q in
                    HStack { Text(q.symbol).font(.system(size: 11, weight: .bold)); Spacer(); Text(Fmt.pct(q.pct)).font(.system(size: 11, weight: .bold)).foregroundStyle(Color.trend(q.change)) }
                }
            }
        case .systemMedium:
            HStack(spacing: 12) {
                VStack(alignment: .leading) { TotalBlock(e: e, big: true); Spacer(); Text(e.date, style: .time).font(.system(size: 9)).foregroundStyle(.secondary) }
                VStack(spacing: 5) { ForEach(e.movers.prefix(4), id: \.symbol) { MoverRow(q: $0) } }
            }
        case .accessoryRectangular:
            let t = e.totals
            VStack(alignment: .leading, spacing: 1) {
                Text("🌙 \(Fmt.money(e.balance, decimals: 0))").font(.headline).widgetAccentable()
                Text("Today \(Fmt.signed(t.dayChange)) (\(Fmt.pct(t.dayPct)))").font(.caption2)
                if let x = t.extChange, Session.now != .open, Session.now != .closed { Text("\(Session.now.rawValue) \(Fmt.signed(x))").font(.caption2) }
                else if let g = t.gain { Text("All time \(Fmt.signed(g))").font(.caption2) }
            }
        case .accessoryCircular:
            let t = e.totals
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: 0) { Text(t.dayChange >= 0 ? "▲" : "▼").font(.system(size: 10)); Text(String(format: "%.1f%%", abs(t.dayPct * 100))).font(.system(size: 12, weight: .bold)).minimumScaleFactor(0.6) }
            }
        case .accessoryInline:
            Text("🌙 \(Fmt.money(e.balance, decimals: 0)) \(Fmt.pct(e.totals.dayPct))")
        default: // large
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top) { TotalBlock(e: e, big: true); Spacer(); Text(e.date, style: .time).font(.system(size: 9)).foregroundStyle(.secondary) }
                Divider()
                ForEach(e.movers.prefix(8), id: \.symbol) { MoverRow(q: $0) }
                Spacer(minLength: 0)
            }
        }
    }
}

@main
struct MidnightWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "MidnightMarket", provider: Provider()) { e in
            WidgetView(e: e)
                .containerBackground(for: .widget) { Color.black }
                .widgetURL(URL(string: "midnightmarket://open"))
        }
        .configurationDisplayName("Midnight Market")
        .description("Your portfolio total, today's change and your biggest movers.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular, .accessoryCircular, .accessoryInline])
    }
}
