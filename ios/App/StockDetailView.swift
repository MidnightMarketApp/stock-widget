import SwiftUI
import Charts

struct StockDetailView: View {
    let symbol: String
    @EnvironmentObject var model: PortfolioModel
    @State private var range: ChartRange = .d1
    @State private var pts: [ChartPoint] = []
    @State private var scrub: ChartPoint?

    var body: some View {
        let q = model.quotes[symbol]
        let first = range == .d1 ? (q?.prevClose ?? pts.first?.v ?? 0) : (pts.first?.v ?? 0)
        let now = scrub?.v ?? q?.price ?? pts.last?.v ?? 0
        let chg = now - first
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text(q?.name ?? symbol).font(.subheadline).foregroundStyle(.secondary)
                Text(Fmt.money(now)).font(.system(size: 36, weight: .bold, design: .rounded)).monospacedDigit()
                Text("\(Fmt.signed(chg)) (\(Fmt.pct(first == 0 ? 0 : chg / first)))  \(scrub.map { $0.t.formatted(date: range == .d1 ? .omitted : .abbreviated, time: range == .d1 || range == .w1 ? .shortened : .omitted) } ?? label)")
                    .font(.subheadline.weight(.semibold)).foregroundStyle(Color.trend(chg))
                chart(first: first)
                Picker("Range", selection: $range) { ForEach(ChartRange.allCases) { Text($0.rawValue).tag($0) } }.pickerStyle(.segmented)
                if let q { stats(q) }
                positions
            }.padding(16)
        }
        .background(Color.black.ignoresSafeArea())
        .navigationTitle(symbol)
        .task(id: range) { pts = (try? await Market.chart(symbol, range)) ?? [] }
    }

    private var label: String { switch range { case .d1: "Today"; case .w1: "Past week"; case .m1: "Past month"; case .m3: "Past 3 months"; case .y1: "Past year"; case .y5: "Past 5 years" } }

    private func chart(first: Double) -> some View {
        let lo = min(pts.map(\.v).min() ?? first, first), hi = max(pts.map(\.v).max() ?? first, first), pad = max((hi - lo) * 0.08, hi * 0.002)
        let up = (pts.last?.v ?? first) >= first
        let costs = positionsHere.compactMap { p in p.1.cost.map { (p.0, $0) } }.filter { $0.1 >= lo - pad * 4 && $0.1 <= hi + pad * 4 }
        return Chart {
            RuleMark(y: .value("Start", first)).foregroundStyle(.white.opacity(0.25)).lineStyle(StrokeStyle(lineWidth: 1, dash: [2, 5]))
            ForEach(costs, id: \.0) { c in
                RuleMark(y: .value("Cost", c.1)).foregroundStyle(c.0 == .roth ? Color.cyan : Color.yellow).lineStyle(StrokeStyle(lineWidth: 1, dash: [5, 4]))
                    .annotation(position: .top, alignment: .trailing) { Text("\(costs.count > 1 ? c.0.label + " cost" : "Your cost") \(Fmt.money(c.1))").font(.caption2).foregroundStyle(c.0 == .roth ? Color.cyan : Color.yellow) }
            }
            ForEach(pts) { p in LineMark(x: .value("Time", p.t), y: .value("Price", p.v)).foregroundStyle(up ? Color.up : Color.down).lineStyle(StrokeStyle(lineWidth: 2.2)) }
            if let s = scrub { RuleMark(x: .value("Time", s.t)).foregroundStyle(.white.opacity(0.5)); PointMark(x: .value("Time", s.t), y: .value("Price", s.v)).foregroundStyle(.white) }
        }
        .chartYScale(domain: (min(lo, costs.map(\.1).min() ?? lo) - pad)...(max(hi, costs.map(\.1).max() ?? hi) + pad))
        .chartXAxis(.hidden).chartYAxis(.hidden)
        .frame(height: 220)
        .chartOverlay { proxy in
            GeometryReader { geo in
                Rectangle().fill(.clear).contentShape(Rectangle())
                    .gesture(DragGesture(minimumDistance: 0)
                        .onChanged { g in
                            let x = g.location.x - geo[proxy.plotFrame!].origin.x
                            if let d: Date = proxy.value(atX: x) { scrub = pts.min { abs($0.t.timeIntervalSince(d)) < abs($1.t.timeIntervalSince(d)) } }
                        }
                        .onEnded { _ in scrub = nil })
            }
        }
        .overlay { if pts.isEmpty { ProgressView() } }
    }

    private func stats(_ q: Quote) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let lo = q.low52, let hi = q.high52, hi > lo {
                Text("52-week range").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        Capsule().fill(LinearGradient(colors: [.red, .yellow, .green], startPoint: .leading, endPoint: .trailing)).frame(height: 6)
                        Circle().fill(.white).frame(width: 14, height: 14).overlay(Circle().stroke(.black, lineWidth: 3))
                            .offset(x: geo.size.width * CGFloat(min(1, max(0, (q.price - lo) / (hi - lo)))) - 7)
                    }
                }.frame(height: 14)
                HStack { Text(Fmt.money(lo)); Spacer(); Text(Fmt.money(hi)) }.font(.caption).foregroundStyle(.secondary)
            }
            if let e = q.extPrice {
                Text("Extended hours \(Fmt.money(e)) (\(Fmt.pct((e - q.price) / q.price)))").font(.caption.weight(.semibold)).foregroundStyle(Color.brand)
            }
        }
    }

    private var positionsHere: [(Account, Holding)] {
        [(Account.individual, model.portfolio.individual), (.roth, model.portfolio.roth)].flatMap { a, l in l.filter { $0.symbol == symbol }.map { (a, $0) } }
    }

    @ViewBuilder private var positions: some View {
        if let q = model.quotes[symbol], !positionsHere.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                Text("Your position").font(.headline)
                ForEach(positionsHere, id: \.0) { a, h in
                    let v = h.shares * q.price
                    VStack(alignment: .leading, spacing: 4) {
                        Text(a.label).font(.caption.weight(.bold)).foregroundStyle(.secondary)
                        HStack { Text("\(Fmt.shares(h.shares)) shares"); Spacer(); Text(Fmt.money(v)).bold() }
                        HStack { Text("Today"); Spacer(); Text(Fmt.signed(h.shares * q.change)).foregroundStyle(Color.trend(q.change)) }
                        if let c = h.cost, c > 0 {
                            let g = h.shares * (q.price - c)
                            HStack { Text("Avg cost \(Fmt.money(c))"); Spacer(); Text("\(Fmt.signed(g)) (\(Fmt.pct(g / (h.shares * c))))").foregroundStyle(Color.trend(g)) }
                        }
                    }.font(.subheadline)
                    .padding(12).background(Color.white.opacity(0.06), in: RoundedRectangle(cornerRadius: 12))
                }
            }
        }
    }
}
