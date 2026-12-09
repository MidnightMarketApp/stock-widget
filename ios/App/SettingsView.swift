import SwiftUI
import UniformTypeIdentifiers

/// Holdings editor + importing from Fidelity or the old Scriptable widget.
struct SettingsView: View {
    @EnvironmentObject var model: PortfolioModel
    @Environment(\.dismiss) private var dismiss
    @State private var account: Account = .individual
    @State private var draft: [Account: [Holding]] = [:]
    @State private var importing = false
    @State private var message: String?

    var body: some View {
        NavigationStack {
            Form {
                Picker("Account", selection: $account) { ForEach(Account.allCases) { Text($0.label).tag($0) } }.pickerStyle(.segmented)
                    .listRowBackground(Color.clear)
                Section {
                    ForEach(Array((draft[account] ?? []).enumerated()), id: \.element.id) { i, _ in
                        HoldingEditRow(holding: binding(i), isWatch: account == .watch)
                    }
                    .onDelete { draft[account]?.remove(atOffsets: $0) }
                    Button { draft[account, default: []].append(Holding(symbol: "", shares: 0)) } label: { Label("Add stock", systemImage: "plus.circle.fill") }
                } header: { Text(account == .watch ? "Ticker" : "Ticker · Shares · Avg cost (optional)") }
                Section {
                    Button { importing = true } label: { Label("Import from a file…", systemImage: "square.and.arrow.down") }
                    if let message { Text(message).font(.footnote).foregroundStyle(message.hasPrefix("⚠") ? .orange : .green) }
                } footer: {
                    Text("Pick a Fidelity positions CSV (Positions → Download on fidelity.com, saved to Files), or the old widget's stock-widget-data.json from the Scriptable folder in iCloud Drive.")
                }
            }
            .scrollContentBackground(.hidden).background(Color.black)
            .navigationTitle("Holdings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Done") { save(); dismiss() }.bold() }
            }
            .fileImporter(isPresented: $importing, allowedContentTypes: [.commaSeparatedText, .json, .plainText, .data]) { res in importFile(res) }
            .onAppear {
                draft = [.individual: model.portfolio.individual, .roth: model.portfolio.roth, .watch: model.portfolio.watchlist.map { Holding(symbol: $0, shares: 0) }]
            }
        }
        .preferredColorScheme(.dark)
    }

    private func binding(_ i: Int) -> Binding<Holding> {
        Binding(get: { draft[account]?[i] ?? Holding(symbol: "", shares: 0) }, set: { if draft[account]?.indices.contains(i) == true { draft[account]?[i] = $0 } })
    }

    private func save() {
        func clean(_ l: [Holding]?, watch: Bool = false) -> [Holding] {
            (l ?? []).map { Holding(symbol: $0.symbol.trimmingCharacters(in: .whitespaces).uppercased(), shares: $0.shares, cost: $0.cost) }
                .filter { !$0.symbol.isEmpty && (watch || $0.shares > 0) }
        }
        var p = model.portfolio
        p.individual = clean(draft[.individual]); p.roth = clean(draft[.roth])
        p.watchlist = Array(NSOrderedSet(array: clean(draft[.watch], watch: true).map(\.symbol))) as? [String] ?? []
        model.portfolio = p
    }

    private func importFile(_ res: Result<URL, Error>) {
        guard case .success(let url) = res else { return }
        let ok = url.startAccessingSecurityScopedResource(); defer { if ok { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url) else { message = "⚠ Couldn't read that file."; return }
        if let p = Importer.scriptableData(data) {
            draft = [.individual: p.individual, .roth: p.roth, .watch: p.watchlist.map { Holding(symbol: $0, shares: 0) }]
            message = "Imported \(p.individual.count + p.roth.count) holdings from the old widget. Press Done to save."
        } else if let text = String(data: data, encoding: .utf8), let f = Importer.fidelityPositions(text) {
            if !f.individual.isEmpty { draft[.individual] = f.individual }
            if !f.roth.isEmpty { draft[.roth] = f.roth }
            message = "Imported \(f.individual.count) Individual and \(f.roth.count) Roth IRA positions from Fidelity. Press Done to save."
        } else { message = "⚠ That doesn't look like a Fidelity positions file or the widget's data file." }
    }
}

struct HoldingEditRow: View {
    @Binding var holding: Holding
    let isWatch: Bool
    var body: some View {
        HStack(spacing: 10) {
            TextField("NVDA", text: Binding(get: { holding.symbol }, set: { holding.symbol = $0.uppercased() }))
                .textInputAutocapitalization(.characters).autocorrectionDisabled().font(.body.weight(.semibold)).frame(width: isWatch ? nil : 80)
            if !isWatch {
                TextField("Shares", value: $holding.shares, format: .number).keyboardType(.decimalPad).frame(width: 90)
                TextField("Cost", value: $holding.cost, format: .number).keyboardType(.decimalPad).foregroundStyle(.secondary)
            }
        }
    }
}
