import SwiftUI
import Charts

struct PortfolioView: View {
    @EnvironmentObject var model: PortfolioModel
    @State private var showEditor = false
    @State private var scrub: ChartPoint?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    header
                    if !model.holdingsAll.isEmpty { portfolioChart }
                    accountPicker
                    holdingsList
                    footer
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 30)
            }
            .refreshable { await model.refresh(); await model.loadChart(force: true) }
            .background(Color.black.ignoresSafeArea())
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    HStack(spacing: 6) { Text("🌙"); Text("Midnight Market").font(.headline) }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showEditor = true } label: { Image(systemName: "slider.horizontal.3") }
                }
            }
            .navigationDestination(for: String.self) { StockDetailView(symbol: $0) }
            .sheet(isPresented: $showEditor) { SettingsView().environmentObject(model) }
        }
    }

    // MARK: header (Robinhood-style)
    private var header: some View {
        let t = model.total
        let shownValue = scrub?.v ?? t.value
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("Total Portfolio").font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
                Spacer()
                SessionPill()
            }
            Text(Fmt.money(shownValue)).font(.system(size: 40, weight: .bold, design: .rounded)).contentTransition(.numericText()).monospacedDigit()
            if let p = scrub, let first = model.chart.first {
                let c = p.v - first.v
                Text("\(Fmt.signed(c)) (\(Fmt.pct(first.v == 0 ? 0 : c / first.v)))  \(p.t.formatted(date: model.chartRange == .d1 ? .omitted : .abbreviated, time: model.chartRange == .d1 || model.chartRange == .w1 ? .shortened : .omitted))")
                    .font(.subheadline.weight(.semibold)).foregroundStyle(Color.trend(c))
            } else {
                HStack(spacing: 10) {
                    StatChip(title: "TODAY", value: t.dayChange, pct: t.dayPct)
                    if let g = t.gain { StatChip(title: "ALL TIME", value: g, pct: t.gainPct ?? 0) }
                    if let e = t.extChange, Session.now != .open {
                        StatChip(title: Session.now == .pre ? "PRE-MARKET" : Session.now == .overnight ? "OVERNIGHT" : "AFTER HOURS", value: e, pct: t.value == 0 ? 0 : e / t.value, tint: .brand)
                    }
                }
            }
        }
        .padding(.top, 6)
    }

    // MARK: chart
    private var portfolioChart: some View {
        let pts = model.chart
        let up = (pts.last?.v ?? 0) >= (pts.first?.v ?? 0)
        let lo = pts.map(\.v).min() ?? 0, hi = pts.map(\.v).max() ?? 1, pad = max((hi - lo) * 0.08, hi * 0.002)
        return VStack(spacing: 10) {
            Chart {
                if let f = pts.first { RuleMark(y: .value("Start", f.v)).foregroundStyle(.white.opacity(0.25)).lineStyle(StrokeStyle(lineWidth: 1, dash: [2, 5])) }
                ForEach(pts) { p in
                    LineMark(x: .value("Time", p.t), y: .value("Value", p.v)).interpolationMethod(.monotone).lineStyle(StrokeStyle(lineWidth: 2.2))
                        .foregroundStyle(up ? Color.up : Color.down)
                }
                if let s = scrub {
                    RuleMark(x: .value("Time", s.t)).foregroundStyle(.white.opacity(0.5))
                    PointMark(x: .value("Time", s.t), y: .value("Value", s.v)).foregroundStyle(.white).symbolSize(50)
                }
            }
            .chartYScale(domain: (lo - pad)...(hi + pad))
            .chartXAxis(.hidden).chartYAxis(.hidden)
            .frame(height: 170)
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
            HStack {
                ForEach(ChartRange.allCases) { r in
                    Button(r.rawValue) { model.chartRange = r; Task { await model.loadChart(force: true) } }
                        .font(.footnote.weight(.bold))
                        .foregroundStyle(model.chartRange == r ? (up ? Color.up : Color.down) : .secondary)
                        .frame(maxWidth: .infinity)
                }
            }
        }
    }

    private var accountPicker: some View {
        Picker("Account", selection: $model.account) {
            ForEach(Account.allCases) { Text($0.label).tag($0) }
        }.pickerStyle(.segmented)
    }

    // MARK: holdings
    private var holdingsList: some View {
        let syms: [(String, Holding?)] = model.account == .watch ? model.portfolio.watchlist.map { ($0, nil) } : model.holdingsShown.map { ($0.symbol, $0) }
        let acct = Totals(model.holdingsShown, model.quotes)
        return VStack(spacing: 0) {
            if model.account != .watch && !syms.isEmpty {
                HStack {
                    Text("\(model.account.label) · \(syms.count) holdings").font(.footnote.weight(.semibold))
                    Spacer()
                    Text(Fmt.money(acct.value)).font(.footnote.weight(.semibold))
                    Text(Fmt.signed(acct.dayChange)).font(.footnote.weight(.semibold)).foregroundStyle(Color.trend(acct.dayChange))
                }.padding(.bottom, 8)
            }
            if syms.isEmpty {
                VStack(spacing: 10) {
                    Text(model.account == .watch ? "Nothing on your watchlist yet." : "No holdings in \(model.account.label) yet.").foregroundStyle(.secondary)
                    Button("Add stocks or import from Fidelity") { showEditor = true }.buttonStyle(.borderedProminent)
                }.frame(maxWidth: .infinity).padding(.vertical, 30)
            }
            ForEach(syms, id: \.0) { sym, h in
                NavigationLink(value: sym) { StockRow(symbol: sym, holding: h, quote: model.quotes[sym], accountValue: acct.value) }
                Divider().overlay(Color.white.opacity(0.08))
            }
        }
    }

    private var footer: some View {
        HStack(spacing: 6) {
            Circle().fill(model.loading ? Color.orange : Color.up).frame(width: 7, height: 7)
            Text(model.updated.map { "Live · updated \($0.formatted(date: .omitted, time: .standard))" } ?? "Loading prices…")
        }.font(.caption).foregroundStyle(.secondary).frame(maxWidth: .infinity)
    }
}

struct StatChip: View {
    let title: String, value: Double, pct: Double
    var tint: Color? = nil
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.caption2.weight(.bold)).foregroundStyle(tint ?? .secondary)
            Text(Fmt.signed(value)).font(.subheadline.weight(.bold)).foregroundStyle(Color.trend(value)).monospacedDigit()
            Text(Fmt.pct(pct)).font(.caption.weight(.semibold)).foregroundStyle(Color.trend(value))
        }
        .padding(10).frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 12))
    }
}

struct SessionPill: View {
    var body: some View {
        let s = Session.now
        HStack(spacing: 5) {
            Circle().fill(s == .open ? Color.up : s == .closed ? .gray : .brand).frame(width: 7, height: 7)
            Text(s.rawValue).font(.caption.weight(.semibold)).foregroundStyle(s == .open ? Color.up : s == .closed ? .secondary : .brand)
        }
    }
}

struct Sparkline: View {
    let values: [Double]; let base: Double
    var body: some View {
        GeometryReader { geo in
            let lo = min(values.min() ?? base, base), hi = max(values.max() ?? base, base), span = max(hi - lo, 0.0001)
            let y = { (v: Double) in geo.size.height - (v - lo) / span * geo.size.height }
            ZStack {
                Path { p in p.move(to: CGPoint(x: 0, y: y(base))); p.addLine(to: CGPoint(x: geo.size.width, y: y(base))) }
                    .stroke(Color.white.opacity(0.25), style: StrokeStyle(lineWidth: 1, dash: [2, 3]))
                Path { p in
                    for (i, v) in values.enumerated() {
                        let pt = CGPoint(x: geo.size.width * CGFloat(i) / CGFloat(max(values.count - 1, 1)), y: y(v))
                        i == 0 ? p.move(to: pt) : p.addLine(to: pt)
                    }
                }.stroke(Color.trend((values.last ?? base) - base), style: StrokeStyle(lineWidth: 1.6, lineJoin: .round))
            }
        }
    }
}

struct StockRow: View {
    let symbol: String, holding: Holding?, quote: Quote?, accountValue: Double
    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(symbol).font(.headline)
                Text(quote?.name ?? "…").font(.caption).foregroundStyle(.secondary).lineLimit(1)
                if let h = holding, let q = quote {
                    let v = h.shares * q.price
                    Text("\(Fmt.money(v)) · \(Fmt.shares(h.shares)) sh\(accountValue > 0 ? String(format: " · %.1f%%", v / accountValue * 100) : "")")
                        .font(.caption.weight(.semibold)).foregroundStyle(.primary.opacity(0.85))
                }
                if let q = quote, let e = q.extPrice, Session.now != .open {
                    Text("\(Session.now == .pre ? "Pre-Market" : Session.now == .overnight ? "Overnight" : "After Hours") \(Fmt.money(e)) \(Fmt.pct((e - q.price) / q.price))")
                        .font(.caption2.weight(.semibold)).foregroundStyle(Color.brand)
                }
            }
            Spacer(minLength: 6)
            if let q = quote, q.spark.count > 1 { Sparkline(values: q.spark, base: q.prevClose).frame(width: 64, height: 30) }
            VStack(alignment: .trailing, spacing: 4) {
                Text(quote.map { Fmt.money($0.price) } ?? "—").font(.subheadline.weight(.semibold)).monospacedDigit()
                if let q = quote {
                    Text(Fmt.pct(q.pct)).font(.caption.weight(.bold)).foregroundStyle(.white)
                        .padding(.horizontal, 8).padding(.vertical, 4)
                        .background(Color.trend(q.change), in: RoundedRectangle(cornerRadius: 7))
                }
            }.frame(minWidth: 78, alignment: .trailing)
        }
        .padding(.vertical, 10)
        .contentShape(Rectangle())
    }
}
