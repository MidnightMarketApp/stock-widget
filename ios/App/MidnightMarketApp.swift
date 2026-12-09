import SwiftUI
import WidgetKit

@main
struct MidnightMarketApp: App {
    @StateObject private var model = PortfolioModel()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            PortfolioView()
                .environmentObject(model)
                .preferredColorScheme(.dark)
                .tint(.brand)
        }
        .onChange(of: phase) { _, p in
            if p == .active { model.startLive() } else { model.stopLive(); WidgetCenter.shared.reloadAllTimelines() }
        }
    }
}

@MainActor
final class PortfolioModel: ObservableObject {
    @Published var portfolio = Store.load() { didSet { if portfolio != oldValue { Store.save(portfolio); WidgetCenter.shared.reloadAllTimelines(); Task { await refresh() } } } }
    @Published var quotes: [String: Quote] = Store.loadQuotes()
    @Published var account: Account = .individual
    @Published var chartRange: ChartRange = .d1
    @Published var chart: [ChartPoint] = []
    @Published var updated: Date?
    @Published var loading = false
    private var timer: Timer?
    private var chartKey = ""

    var holdingsAll: [Holding] { portfolio.holdings(nil) }
    var holdingsShown: [Holding] { portfolio.holdings(account) }
    var total: Totals { Totals(holdingsAll, quotes) }

    func startLive() {
        Task { await refresh() }
        timer?.invalidate()
        // live while the app is open: every 10 seconds when the market is moving, every minute otherwise
        let every: TimeInterval = Session.now == .closed ? 60 : 10
        timer = Timer.scheduledTimer(withTimeInterval: every, repeats: true) { [weak self] _ in Task { await self?.refresh() } }
    }
    func stopLive() { timer?.invalidate(); timer = nil }

    func refresh() async {
        let syms = portfolio.allSymbols
        guard !syms.isEmpty else { return }
        loading = true
        let q = await Market.quotes(syms)
        if !q.isEmpty { quotes.merge(q) { $1 }; Store.saveQuotes(quotes); updated = Date() }
        await loadChart()
        loading = false
    }

    func loadChart(force: Bool = false) async {
        let key = chartRange.rawValue + holdingsAll.map { "\($0.symbol)\($0.shares)" }.joined()
        if !force && key == chartKey && chartRange != .d1 && !chart.isEmpty { return }
        chartKey = key
        let pts = await Market.portfolioChart(holdingsAll, chartRange)
        // finish the 1D line at the live value
        if chartRange == .d1, !pts.isEmpty { chart = pts + [ChartPoint(t: Date(), v: total.value)] } else { chart = pts }
    }

    func setHoldings(_ a: Account, _ list: [Holding]) {
        switch a { case .individual: portfolio.individual = list; case .roth: portfolio.roth = list; case .watch: portfolio.watchlist = list.map(\.symbol) }
    }
}
