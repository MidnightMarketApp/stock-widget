// Midnight Market - main process
const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, screen, dialog, Notification, safeStorage } = require('electron');
// the last few errors, sent along with "Report a problem"
const recentErrors = [];
{ const orig = console.error.bind(console);
  console.error = (...a) => { try { recentErrors.push(new Date().toISOString().slice(11, 19) + ' ' + a.map(x => x && x.stack ? x.message : String(x)).join(' ')); if (recentErrors.length > 30) recentErrors.shift(); } catch {} orig(...a); }; }
const path = require('path');
const fs = require('fs');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const ACCOUNTS = ['individual', 'roth'];
const MIN_W = 180, MIN_H = 180;

// Display name. A per-PC override lives in resources/app-name.txt (outside app-live,
// so auto-updates never touch it). Storage stays under the original app id.
function readAppName() {
  try {
    const n = fs.readFileSync(path.join(process.resourcesPath, 'app-name.txt'), 'utf8').replace(/^\uFEFF/, '').trim();
    if (n && n.length <= 40) return n;
  } catch {}
  return 'Midnight Market';
}
const APP_NAME = readAppName();
// Running the source must never update itself or share the installed widget's settings.
if (!app.isPackaged) {
  const sandbox = path.join(app.getPath('appData'), 'Midnight Market Development');
  fs.mkdirSync(sandbox, {recursive:true});
  app.setPath('userData', sandbox);
}

const DEFAULTS = {
  accounts: { individual: [], roth: [] },   // each: [{ symbol, shares, cost }]
  activeAccount: 'individual',
  position: null,          // { x, y }
  width: 380,
  height: 470,
  alwaysOnTop: false,
  locked: false,
  launchAtLogin: false,
  refreshSeconds: 2,
  displayMode: 0,
  theme: 'default',        // default | oled
  watchlist: [],           // ['TSLA', ...]
  alerts: [],              // [{ id, symbol, type: above|below|move, value, active }]
  history: [],             // [{ d: 'YYYY-MM-DD', t, i, r }] daily portfolio values
  trades: [],              // imported buys and sells: [{ d, sym, qty (+buy / -sell), price, a: 'individual'|'roth' }]
  view: 'list',            // list | insights | alloc | hist | night
  benchmark: 'SPY', showMarkers: true, listOrder: 'default', insightTab: 'impact',
  autoImport: true,        // pick up Fidelity positions CSVs from Downloads
  lastAutoImport: null,
  botEnabled: false,       // host the Midnight Market Discord bot on this PC
  xAccounts: [],
  xDailyCap: 200,
  discordShare: true
};

let win = null;
let tray = null;
let data = null;

// ---------- persistence ----------
const storePath = () => path.join(app.getPath('userData'), 'widget-data.json');
function load() {
  let d;
  try { d = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(storePath(), 'utf8')) }; }
  catch { d = { ...DEFAULTS, autoImport:app.isPackaged }; }
  // migrate v1 (single holdings list) -> Individual account
  if (Array.isArray(d.holdings)) {
    d.accounts = { individual: d.holdings, roth: [] };
    delete d.holdings;
  }
  d.accounts = { individual: [], roth: [], ...(d.accounts || {}) };
  if (![...ACCOUNTS, 'watch'].includes(d.activeAccount)) d.activeAccount = 'individual';
  delete d.size;
  return d;
}
let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(storePath()), { recursive: true });
      fs.writeFileSync(storePath(), JSON.stringify(data, null, 2));
    } catch (e) { console.error('save failed', e); }
  }, 150);
}

function saveNow() {
  clearTimeout(saveTimer);
  try { fs.mkdirSync(path.dirname(storePath()), { recursive: true }); fs.writeFileSync(storePath(), JSON.stringify(data, null, 2)); }
  catch (e) { console.error('save failed', e); }
}

// ---------- quotes (Yahoo Finance chart endpoint, no API key) ----------
function period(m, name) {
  const tp = m.tradingPeriods?.[name];
  const p = Array.isArray(tp) ? (Array.isArray(tp[0]) ? tp[0][0] : tp[0]) : null;
  return p || m.currentTradingPeriod?.[name] || null;
}

function sessionNow(m) {
  const c = m.currentTradingPeriod || {};
  const now = Date.now() / 1000;
  const inP = (p) => p && now >= p.start && now < p.end;
  if (inP(c.regular)) return 'open';
  if (inP(c.pre)) return 'pre';
  if (inP(c.post)) return 'post';
  return 'closed';
}

// live chart bars and the two-second quote come from the same market response.
const recentBars = new Map();
async function fetchQuote(symbol) {
  const qs = 'range=1d&interval=1m&includePrePost=true';
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
  let lastErr;
  for (const host of hosts) {
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?${qs}&_=${Date.now()}`;
      const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, cache: 'no-store', signal: globalThis.AbortSignal?.timeout?.(10000) });
      const j = await r.json().catch(() => null);
      const res = j?.chart?.result?.[0];
      if (!res) {
        const desc = j?.chart?.error?.description || `HTTP ${r.status}`;
        if (r.status === 404 || /No data found/i.test(desc)) throw Object.assign(new Error('Unknown ticker'), { fatal: true });
        throw new Error(desc);
      }
      const m = res.meta || {};
      const ts = res.timestamp || [];
      const cl = res.indicators?.quote?.[0]?.close || [];
      const op = res.indicators?.quote?.[0]?.open || [];
      const reg = period(m, 'regular');
      // the price at the 9:30 AM open of the session in this chart (none yet before the bell)
      let dayOpen = null, dayOpenTime = null;
      if (reg) for (let i = 0; i < ts.length; i++) {
        if (ts[i] >= reg.start && ts[i] < reg.end && Number.isFinite(op[i] ?? cl[i]) && (op[i] ?? cl[i]) > 0) { dayOpen = op[i] ?? cl[i]; dayOpenTime = ts[i] * 1000; break; }
      }

      // regular-session points for the sparkline; last point overall for extended hours
      const spark = [], points = [];
      let lastIdx = -1;
      for (let i = 0; i < ts.length; i++) {
        if (cl[i] == null) continue;
        if (Number.isFinite(ts[i]) && Number.isFinite(cl[i]) && cl[i]>0) points.push({t:ts[i]*1000,v:cl[i]});
        lastIdx = i;
        if (!reg || (ts[i] >= reg.start && ts[i] < reg.end)) spark.push(cl[i]);
      }

      const price = m.regularMarketPrice ?? (spark.length ? spark[spark.length - 1] : null);
      const prevClose = m.chartPreviousClose ?? m.previousClose ?? price;

      let extPrice = null, extSession = null, extTime = null;
      if (reg && lastIdx >= 0 && price != null) {
        const t = ts[lastIdx];
        if (t >= reg.end) extSession = 'post';
        else if (t < reg.start) extSession = 'pre';
        if (extSession) { extPrice = cl[lastIdx]; extTime = t * 1000; }
      }

      if (points.length>1 || m.instrumentType==='MUTUALFUND') {
        recentBars.set(symbol,{at:Date.now(),data:{points,currency:m.currency || null,prevClose,instrumentType:m.instrumentType}});
        if (recentBars.size>200) recentBars.delete(recentBars.keys().next().value);
      }
      const session = sessionNow(m);
      return {
        symbol: symbol.toUpperCase(),
        name: m.shortName || m.longName || symbol.toUpperCase(),
        price, prevClose, hasPrevClose:(m.chartPreviousClose ?? m.previousClose)>0, instrumentType:m.instrumentType,
        extPrice, extSession, extTime, dayOpen, dayOpenTime,
        currency: m.currency || 'USD',
        spark: spark.length >= 2 ? spark : cl.filter(v => v != null),
        session,
        marketOpen: session === 'open',
        time: m.regularMarketTime ? m.regularMarketTime * 1000 : Date.now(),
        dayHigh: m.regularMarketDayHigh ?? null, dayLow: m.regularMarketDayLow ?? null,
        wkHigh: m.fiftyTwoWeekHigh ?? null, wkLow: m.fiftyTwoWeekLow ?? null,
        volume: m.regularMarketVolume ?? null
      };
    } catch (e) {
      lastErr = e;
      if (e.fatal) break;
    }
  }
  throw lastErr || new Error('Failed');
}

ipcMain.handle('quotes:fetch', async (_e, symbols) => {
  const results = await Promise.allSettled(symbols.map(fetchQuote));
  return results.map((r, i) => r.status === 'fulfilled'
    ? { symbol: symbols[i], ok: true, data: r.value }
    : { symbol: symbols[i], ok: false, error: String(r.reason?.message || r.reason) });
});

// ---------- charts for the detail / history views ----------
const CHART_RANGES = { live: '1m', week: '5m', pm1: '60m', pm3: '60m', py1: '1d', py5: '1d', '1d': '5m', '5d': '15m', '1mo': '1d', '3mo': '1d', '6mo': '1d', '1y': '1d', '5y': '1wk', ytd: '1d' };
async function fetchChart(symbol, range) {
  const recent=range==='live' && recentBars.get(symbol);
  if (recent && Date.now()-recent.at<45000) return recent.data;
  const interval = CHART_RANGES[range];
  if (!interval) throw new Error('bad range');
  let lastErr;
  for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?range=${({ live: '1d', week: '5d', pm1: '1mo', pm3: '3mo', py1: '1y', py5: '5y' })[range] || range}&interval=${interval}&includePrePost=${range === 'live' || range === '1d' || range === '5d'}&_=${Date.now()}`;
      const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, cache: 'no-store', signal: globalThis.AbortSignal?.timeout?.(10000) });
      const j = await r.json().catch(() => null);
      const res = j?.chart?.result?.[0];
      if (!res) throw new Error(j?.chart?.error?.description || `HTTP ${r.status}`);
      const ts = res.timestamp || [], cl = res.indicators?.quote?.[0]?.close || [];
      const points = [];
      for (let i = 0; i < ts.length; i++) if (cl[i] != null) points.push({ t: ts[i] * 1000, v: cl[i] });
      return { points, instrumentType:res.meta?.instrumentType, currency:res.meta?.currency || null, prevClose: res.meta?.chartPreviousClose ?? res.meta?.previousClose ?? null };
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('Failed');
}
ipcMain.handle('chart:fetch', (_e, symbol, range) => fetchChart(symbol, range));

ipcMain.on('notify', (_e, { title, body }) => {
  try {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, subtitle: APP_NAME, body, icon: path.join(__dirname, 'assets', 'icon.png') });
    n.on('click', () => { if (win) { win.show(); win.focus(); } });
    n.show();
  } catch (e) { console.error('notify failed', e); }
});

// ---------- Fidelity positions CSV import ----------
function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
const num = (s) => { const v = parseFloat(String(s || '').replace(/[$,+%\s]/g, '')); return isFinite(v) ? v : null; };

function parseFidelityPositions(text) {
  const rows = parseCsv(text.replace(/^﻿/, ''));
  const hi = rows.findIndex(r => r.some(c => /^symbol$/i.test(c.trim())));
  if (hi < 0) throw new Error('This doesn\'t look like a Fidelity positions file (no "Symbol" column).');
  const head = rows[hi].map(c => c.trim().toLowerCase());
  const col = (re) => head.findIndex(h => re.test(h));
  const iSym = col(/^symbol$/), iQty = col(/^quantity$/), iAvg = col(/average cost basis/),
        iTot = col(/cost basis total/), iType = col(/^type$/), iAcct = col(/^account name$/);
  if (iQty < 0) throw new Error('No "Quantity" column found.');

  const out = new Map(); // account name -> Map(symbol -> agg)
  for (const r of rows.slice(hi + 1)) {
    const sym = (r[iSym] || '').trim().toUpperCase();
    if (!sym || /pending/i.test(sym) || sym.endsWith('**')) continue;  // cash / money market / pending
    if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(sym)) continue;              // skips options, CUSIPs, footer text
    const shares = num(r[iQty]);
    if (!(shares > 0)) continue;
    if (iType >= 0 && /short/i.test(r[iType] || '')) continue;
    const acctName = iAcct >= 0 ? (r[iAcct] || '').trim() : '';
    let total = iTot >= 0 ? num(r[iTot]) : null;
    if (total == null && iAvg >= 0 && num(r[iAvg]) != null) total = num(r[iAvg]) * shares;
    if (!out.has(acctName)) out.set(acctName, new Map());
    const agg = out.get(acctName);
    const a = agg.get(sym) || { shares: 0, cost: 0, costKnown: true };
    a.shares += shares;
    if (total == null) a.costKnown = false; else a.cost += total;
    agg.set(sym, a);
  }
  const toList = (agg) => [...agg].map(([symbol, a]) => ({
    symbol,
    shares: +a.shares.toFixed(6),
    cost: a.costKnown && a.shares ? +(a.cost / a.shares).toFixed(4) : null
  }));
  // one group per Fidelity account in the file; the widget decides which tab each goes to
  return [...out].map(([name, agg]) => ({ name, holdings: toList(agg) })).filter(g => g.holdings.length);
}

// ---------- Fidelity activity (buy / sell history) import ----------
// Fidelity.com → Activity & Orders → History → Download. Gives the real number of shares you held on each past day,
// so the history charts stop assuming you always owned today's shares.
const isActivityCsv = (text) => { const h = text.slice(0, 3000).toLowerCase(); return h.includes('run date') && h.includes('action') && h.includes('symbol'); };
function parseFidelityActivity(text) {
  const rows = parseCsv(text.replace(/^﻿/, ''));
  const hi = rows.findIndex(r => r.some(c => /^run date$/i.test(c.trim())) && r.some(c => /^action$/i.test(c.trim())));
  if (hi < 0) throw new Error('This doesn\'t look like a Fidelity activity file (no "Run Date" and "Action" columns).');
  const head = rows[hi].map(c => c.trim().toLowerCase());
  const col = (re) => head.findIndex(h => re.test(h));
  const iDate = col(/^run date$/), iAct = col(/^action$/), iSym = col(/^symbol$/), iQty = col(/^quantity$/),
        iPrice = col(/^price( \(\$\))?$/), iAcct = col(/^account( name)?$/), iNum = col(/^account number$/), iDesc = col(/description/), iAmt = col(/^amount( \(\$\))?$/);
  if (iQty < 0 || iSym < 0) throw new Error('No "Symbol" or "Quantity" column found.');
  const out = [], divs = [];
  out.divs = divs;
  for (const r of rows.slice(hi + 1)) {
    const m = String(r[iDate] || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (!m) continue;                                                          // footer text
    const sym = String(r[iSym] || '').trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(sym) || sym.endsWith('**')) continue;   // cash, money market, options, CUSIPs
    const act = String(r[iAct] || '').trim();
    if (/money market|core position/i.test(act + ' ' + (iDesc >= 0 ? r[iDesc] : '')) || /^[A-Z]{3}XX$/.test(sym)) continue;   // cash sweep (SPAXX etc.)
    if (/split/i.test(act)) continue;                                          // chart prices are already split-adjusted
    let qty = num(r[iQty]);
    if (/dividend received|interest earned|cap gain/i.test(act) && iAmt >= 0 && num(r[iAmt]) > 0) {   // cash dividends, for the dividend tracker
      const kind = /cap gain/i.test(act) ? 'Capital gain' : /interest/i.test(act) ? 'Interest' : 'Dividend';
      divs.push({ kind, d: `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`, sym, amt: num(r[iAmt]),
        acct: [iAcct >= 0 ? r[iAcct] : '', iNum >= 0 ? r[iNum] : ''].join(' ').trim(), num: iNum >= 0 ? String(r[iNum] || '').trim() : '' });
      continue;
    }
    if (!qty) continue;                                                        // fees, interest
    if (/\bsold\b|\bsell\b|redemption/i.test(act)) qty = -Math.abs(qty);   // some exports list sells as positive
    else if (/\bbought\b|\bbuy\b|reinvest/i.test(act)) qty = Math.abs(qty);
    out.push({ d: `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`, sym, qty: +qty.toFixed(6), price: iPrice >= 0 ? num(r[iPrice]) : null,
      amt: iAmt >= 0 ? num(r[iAmt]) : null,      // cash in/out of the account for this trade, fees included (negative for buys)
      acct: [iAcct >= 0 ? r[iAcct] : '', iNum >= 0 ? r[iNum] : ''].join(' ').trim(), num: iNum >= 0 ? String(r[iNum] || '').trim() : '', act: act.slice(0, 60) });
  }
  return out;
}
// add trades to the saved history, replacing whatever was saved for the same accounts and dates (so importing twice is safe)
// account -> its holdings (as JSON) from just before a history file moved the shares forward.
// A screen that was already open can send that exact old list back when you press Done; it must not undo the buys.
const rolledFrom = {};
function applyTrades(list, fallback) {
  const receipts = list.divs || [];
  const single = ![...list, ...receipts].some(t => t.acct);
  const bucket = (a) => /roth/i.test(a) ? 'roth' : /individual|brokerage|joint/i.test(a) ? 'individual' : (single ? fallback : 'individual');
  const add = list.map(t => ({ d: t.d, sym: t.sym, qty: t.qty, price: t.price, amt: t.amt, act: t.act, n: t.num || '', a: bucket(t.acct) }));
  const dAdd = receipts.map(t => ({ d:t.d, sym:t.sym, amt:t.amt, n:t.num || '', a:bucket(t.acct), kind:t.kind || 'Payout' }));
  if (!add.length && !dAdd.length) return null;
  const span = {};
  for (const t of add) { const x = span[t.a] || (span[t.a] = { lo: t.d, hi: t.d }); if (t.d < x.lo) x.lo = t.d; if (t.d > x.hi) x.hi = t.d; }
  // a different Fidelity account number for the same tab means a different person's history: drop the old one entirely
  const nums = {}; for (const t of add) if (t.n) (nums[t.a] = nums[t.a] || new Set()).add(t.n);
  const keep = (data.trades || []).filter(t => !(span[t.a] && t.d >= span[t.a].lo && t.d <= span[t.a].hi))
    .filter(t => !(nums[t.a] && !nums[t.a].has(t.n || '')));
  data.trades = [...keep, ...add].sort((a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : 0);
  // Dividend-only downloads replace payouts independently of trades. A payout
  // outside the file's trade dates must not be duplicated on a second import.
  const dSpan = {}, dNums = {...nums};
  for (const t of dAdd) {
    const x = dSpan[t.a] ||= { lo:t.d, hi:t.d };
    if (t.d < x.lo) x.lo = t.d;
    if (t.d > x.hi) x.hi = t.d;
    if (t.n) (dNums[t.a] ||= new Set()).add(t.n);
  }
  data.dividends = [...(data.dividends || []).filter(t => {
    const x = dSpan[t.a];
    return !(x && t.d >= x.lo && t.d <= x.hi) && (!dNums[t.a] || dNums[t.a].has(t.n || ''));
  }), ...dAdd].sort((a,b) => a.d.localeCompare(b.d));
  if (!add.length) {
    save();
    return `Imported ${dAdd.length} payout${dAdd.length === 1 ? '' : 's'}`;
  }
  // buys and sells newer than your last positions update change your share counts (so the history file alone keeps you current)
  const changed = [];
  for (const a of Object.keys(span)) {
    const asOf = (data.holdingsAsOf || {})[a];
    if (!asOf) { (data.holdingsAsOf = data.holdingsAsOf || {})[a] = span[a].hi; continue; }   // first import: assume positions are current
    const newer = add.filter(t => t.a === a && t.d > asOf).sort((a,b) => a.d.localeCompare(b.d));
    if (!newer.length) continue;
    const list2 = (data.accounts[a] || []).map(h => ({ ...h }));
    for (const t of newer) {
      let h = list2.find(x => x.symbol === t.sym);
      if (!h) { h = { symbol: t.sym, shares: 0, cost: null }; list2.push(h); }
      const before = +h.shares || 0, after = Math.max(0, +(before + t.qty).toFixed(6));
      if (t.qty > 0 && h.cost != null && h.cost !== '' && after > 0 && !/reinvest/i.test(t.act || ''))   // re-average a cost you typed in
        h.cost = +(((+h.cost) * before + (t.amt != null ? -t.amt : t.qty * (+t.price || 0))) / after).toFixed(4);
      h.shares = after;
      changed.push(`${t.qty > 0 ? '+' : ''}${t.qty} ${t.sym}`);
    }
    rolledFrom[a] = JSON.stringify(data.accounts[a] || []);   // the list before this roll-forward (see store:set)
    data.accounts[a] = list2.filter(h => h.shares > 0);
    data.holdingsAsOf[a] = newer.reduce((m, t) => t.d > m ? t.d : m, asOf);
  }
  save();
  if (changed.length) { syncDiscord(false).catch(() => {}); if (bot) bot.syncOwner(); }
  const lo = add.reduce((m, t) => t.d < m ? t.d : m, add[0].d);
  const accts = Object.keys(span).map(a => a === 'roth' ? 'Roth IRA' : 'Individual').join(' and ');
  if (changed.length) return `Updated your shares (${changed.slice(0, 4).join(', ')}${changed.length > 4 ? '…' : ''}) and imported ${add.length} buys and sells since`
    + ` ${new Date(lo + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
  return `Imported ${add.length} buys and sells (${accts}) since ${new Date(lo + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
}
ipcMain.handle('import:activity', async (_e, fallback) => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose your Fidelity history CSV files (you can pick several)',
    defaultPath: app.getPath('downloads'),
    filters: [{ name: 'CSV', extensions: ['csv'] }],
    properties: ['openFile', 'multiSelections']
  });
  if (r.canceled || !r.filePaths.length) return { canceled: true };
  // each file only replaces its own dates, so several 90-day downloads stack into one long history
  let files = 0, trades = 0, payouts = 0;
  const bad = [], batches = [], initial = { ...(data.holdingsAsOf || {}) };
  for (const f of r.filePaths) {
    try {
      const list = parseFidelityActivity(fs.readFileSync(f, 'utf8'));
      if (!list.length && !list.divs.length) { bad.push(path.basename(f)); continue; }
      batches.push(list);
    } catch { bad.push(path.basename(f)); }
  }
  if (!batches.length) return { error: 'No trades or payouts found. Choose a Fidelity activity history CSV.' };
  // Apply chronologically. First-time imports assume the positions already
  // represent the latest snapshot, even when several files are selected.
  const latest = list => list.reduce((d,t) => t.d>d ? t.d : d,'');
  batches.sort((a,b) => latest(a).localeCompare(latest(b)));
  const firstAsOf = {};
  for (const list of batches) {
    for (const a of ACCOUNTS) if (!initial[a]) delete (data.holdingsAsOf || {})[a];
    applyTrades(list, ACCOUNTS.includes(fallback) ? fallback : 'individual');
    for (const a of ACCOUNTS) if (!initial[a] && data.holdingsAsOf?.[a] > (firstAsOf[a] || '')) firstAsOf[a] = data.holdingsAsOf[a];
    files++; trades += list.length; payouts += list.divs.length;
  }
  data.holdingsAsOf = { ...(data.holdingsAsOf || {}), ...firstAsOf };
  save();
  const all = data.trades || [];
  const since = all.length ? new Date(all[0].d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  const counts = [trades && `${trades} buys and sells`, payouts && `${payouts} payout${payouts === 1 ? '' : 's'}`].filter(Boolean).join(' and ');
  return { summary: `Imported ${counts} from ${files} file${files > 1 ? 's' : ''}` + (since ? `. History starts ${since}` : '') + (bad.length ? ` (skipped ${bad.join(', ')})` : ''), store: publicData() };
});
ipcMain.handle('trades:clear', () => { data.trades = []; data.dividends = []; data.holdingsAsOf = {}; save(); return publicData(); });

ipcMain.handle('import:fidelity', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose your Fidelity positions CSV',
    defaultPath: app.getPath('downloads'),
    filters: [{ name: 'CSV', extensions: ['csv'] }],
    properties: ['openFile']
  });
  if (r.canceled || !r.filePaths[0]) return { canceled: true };
  try {
    const groups = parseFidelityPositions(fs.readFileSync(r.filePaths[0], 'utf8'));
    if (!groups.length) return { error: 'No stock positions found in that file.' };
    return { groups, file: path.basename(r.filePaths[0]) };
  } catch (e) { return { error: e.message }; }
});

// ---------- auto-import: watch Downloads for new Fidelity positions files ----------
function mergeInto(list, add) {
  const m = new Map();
  for (const h of [...list, ...add]) {
    const c = m.get(h.symbol) || { symbol: h.symbol, shares: 0, costTotal: 0, costKnown: true };
    c.shares += +h.shares || 0;
    if (h.cost == null) c.costKnown = false; else c.costTotal += h.cost * (+h.shares || 0);
    m.set(h.symbol, c);
  }
  return [...m.values()].map(c => ({ symbol: c.symbol, shares: +c.shares.toFixed(6), cost: c.costKnown && c.shares ? +(c.costTotal / c.shares).toFixed(4) : null }));
}

function autoImportFile(full) {
  if (data.autoImport === false) return;
  let st;
  try { st = fs.statSync(full); } catch { return; }
  if (!st.isFile() || st.size === 0 || st.size > 5 * 1024 * 1024) return;
  const sig = `${full}|${st.mtimeMs}|${st.size}`;
  if (data.lastAutoImport === sig) return;
  let text;
  try { text = fs.readFileSync(full, 'utf8'); } catch { return; }
  if (isActivityCsv(text)) {                    // a buy/sell history file
    let summary = null;
    try { summary = applyTrades(parseFidelityActivity(text), ACCOUNTS.includes(data.activeAccount) ? data.activeAccount : 'individual'); } catch { return; }
    if (!summary) return;
    data.lastAutoImport = sig; save();
    send('ui:imported', { store: publicData(), summary });
    try { if (Notification.isSupported()) new Notification({ title: APP_NAME, body: summary + ` (${path.basename(full)})` }).show(); } catch {}
    return;
  }
  const head = text.slice(0, 2000).toLowerCase();
  if (!(head.includes('symbol') && head.includes('quantity') && head.includes('account'))) return;  // not a Fidelity positions file
  let groups;
  try { groups = parseFidelityPositions(text); } catch { return; }
  if (!groups.length) return;
  const single = groups.length === 1;
  const fallback = ACCOUNTS.includes(data.activeAccount) ? data.activeAccount : 'individual';
  const incoming = {};
  for (const g of groups) {
    const b = /roth/i.test(g.name) ? 'roth' : /individual|brokerage|joint/i.test(g.name) ? 'individual' : (single ? fallback : 'individual');
    incoming[b] = mergeInto(incoming[b] || [], g.holdings);
  }
  data.accounts = { ...data.accounts, ...incoming };
  data.holdingsAsOf = { ...(data.holdingsAsOf || {}) }; for (const b of Object.keys(incoming)) data.holdingsAsOf[b] = todayET();
  data.lastAutoImport = sig;
  save();
  const parts = Object.keys(incoming).map(b => `${incoming[b].length} ${b === 'roth' ? 'Roth IRA' : 'Individual'}`);
  const summary = `Imported from Fidelity: ${parts.join(' · ')} positions`;
  send('ui:imported', { store: publicData(), summary });
  try { if (Notification.isSupported()) new Notification({ title: APP_NAME, body: summary + ` (${path.basename(full)})` }).show(); } catch {}
}

function watchDownloads() {
  const dir = app.getPath('downloads');
  const timers = new Map();
  try {
    fs.watch(dir, (_ev, file) => {
      if (!file || !/\.csv$/i.test(file)) return;          // ignores .crdownload / .tmp until renamed
      const full = path.join(dir, file);
      clearTimeout(timers.get(full));
      timers.set(full, setTimeout(() => { timers.delete(full); autoImportFile(full); }, 1500));
    });
  } catch (e) { console.error('downloads watch failed', e); }
}

// ---------- overnight prices (Alpaca, Blue Ocean ATS feed) ----------
// The secret key is encrypted with Windows' own protection (DPAPI via safeStorage)
// and never sent to the widget's UI.
function alpacaCreds() {
  if (!data.alpacaKeyId || !data.alpacaSecretEnc) return null;
  try {
    const buf = Buffer.from(data.alpacaSecretEnc, 'base64');
    const secret = data.alpacaSecretPlain ? buf.toString('utf8') : safeStorage.decryptString(buf);
    return { id: data.alpacaKeyId, secret };
  } catch { return null; }
}
ipcMain.handle('alpaca:set', (_e, { id, secret }) => {
  id = String(id || '').trim(); secret = String(secret || '').trim();
  if (!id) {
    delete data.alpacaKeyId; delete data.alpacaSecretEnc; delete data.alpacaSecretPlain;
  } else {
    data.alpacaKeyId = id;
    if (secret) {
      const enc = safeStorage.isEncryptionAvailable();
      data.alpacaSecretEnc = (enc ? safeStorage.encryptString(secret) : Buffer.from(secret, 'utf8')).toString('base64');
      data.alpacaSecretPlain = !enc;
    }
  }
  data.hasAlpaca = !!(data.alpacaKeyId && data.alpacaSecretEnc);
  save();
  return publicData();
});
// Alpaca uses BRK.B where Yahoo uses BRK-B, and has no indexes, crypto or currencies (^GSPC, BTC-USD, EURUSD=X).
// One symbol Alpaca can't read makes it reject the whole request (error 400), so those are left out and bad ones are remembered.
const alpacaBad = new Set();
function alpacaSym(sym) {
  const s = String(sym || '').toUpperCase().trim();
  if (!/^[A-Z][A-Z0-9]{0,5}([.-][A-Z0-9]{1,2})?$/.test(s) || /-USD$/.test(s)) return null;
  return s.replace('-', '.');
}
async function alpacaLatest(c, list) {
  const url = `https://data.alpaca.markets/v2/stocks/quotes/latest?symbols=${encodeURIComponent(list.join(','))}&feed=overnight`;
  const r = await fetch(url, { headers: { 'APCA-API-KEY-ID': c.id, 'APCA-API-SECRET-KEY': c.secret, Accept: 'application/json' }, cache: 'no-store', signal: globalThis.AbortSignal?.timeout?.(5000) });
  if (r.status === 401 || r.status === 403) throw new Error('Alpaca didn\'t accept the key. Check the Key ID and Secret.');
  if (r.status === 429) throw new Error('Alpaca rate limit, slowing down');
  if (r.status === 400) { const e = new Error('Alpaca error 400: ' + ((await r.text().catch(() => '')) || '').slice(0, 120)); e.bad = true; throw e; }
  if (!r.ok) throw new Error('Alpaca error ' + r.status);
  return (await r.json()).quotes || {};
}
async function fetchOvernight(symbols) {
  const c = alpacaCreds();
  if (!c) throw new Error('No Alpaca key saved');
  const back = {};   // Alpaca symbol -> the widget's symbol
  for (const s of symbols || []) { const a = alpacaSym(s); if (a && !alpacaBad.has(a)) back[a] = s; }
  const list = Object.keys(back);
  if (!list.length) return {};
  let quotes;
  try { quotes = await alpacaLatest(c, list); }
  catch (e) {
    if (!e.bad) throw e;
    // find the symbol(s) Alpaca can't read, then carry on without them
    quotes = {};
    for (const sym of list) {
      try { Object.assign(quotes, await alpacaLatest(c, [sym])); }
      catch (e2) { if (e2.bad) alpacaBad.add(sym); else throw e2; }
    }
    if (alpacaBad.size >= list.length) throw e;
  }
  const out = {};
  for (const [sym, q] of Object.entries(quotes)) {
    const bp = +q.bp, ap = +q.ap;
    if (!back[sym] || !(bp > 0 && ap > 0 && ap >= bp)) continue;
    const t = Date.parse(String(q.t || '').replace(/(\.\d{3})\d+/, '$1'));   // Safari can't read nanosecond timestamps
    out[back[sym]] = { price: +((bp + ap) / 2).toFixed(4), bid: bp, ask: ap, time: t || Date.now() };
  }
  return out;
}
ipcMain.handle('overnight:fetch', (_e, symbols) => fetchOvernight(symbols));
// minute bars from the overnight session (8 PM to 4 AM New York time), so charts have no holes for the minutes the app wasn't open
async function fetchOvernightBars(symbols, sinceMs, timeframe) {
  const c = alpacaCreds();
  const back = {};
  for (const x of symbols || []) { const a = alpacaSym(x); if (a && !alpacaBad.has(a)) back[a] = x; }
  symbols = Object.keys(back);
  if (!c || !symbols.length) return {};
  const tf = ['1Min', '5Min', '15Min'].includes(timeframe) ? timeframe : '1Min';
  const start = new Date(Math.max(+sinceMs || 0, Date.now() - 8 * 864e5)).toISOString();
  const out = {};
  let token = '';
  for (let page = 0; page < 5; page++) {
    const url = `https://data.alpaca.markets/v2/stocks/bars?symbols=${encodeURIComponent(symbols.join(','))}&timeframe=${tf}&start=${encodeURIComponent(start)}&end=${encodeURIComponent(new Date(Date.now() - 16 * 60e3).toISOString())}&limit=10000&feed=overnight${token ? '&page_token=' + encodeURIComponent(token) : ''}`;
    const r = await fetch(url, { headers: { 'APCA-API-KEY-ID': c.id, 'APCA-API-SECRET-KEY': c.secret, Accept: 'application/json' }, cache: 'no-store' });
    if (!r.ok) { console.error('overnight bars', r.status, (await r.text().catch(() => '')).slice(0, 200)); break; }
    const j = await r.json();
    for (const [sym, bars] of Object.entries(j.bars || {})) {
      for (const b of bars || []) { const t = Date.parse(String(b.t).replace(/(\.\d{3})\d+/, '$1')); if (t && +b.c > 0 && back[sym]) (out[back[sym]] = out[back[sym]] || []).push({ t, v: +b.c }); }
    }
    if (!j.next_page_token) break;
    token = j.next_page_token;
  }
  return out;
}
ipcMain.handle('overnight:bars', (_e, symbols, sinceMs, timeframe) => fetchOvernightBars(symbols || [], sinceMs, timeframe).catch(() => ({})));

// ---------- encrypted secrets (Windows DPAPI via safeStorage) ----------
function encSecret(v) {
  const enc = safeStorage.isEncryptionAvailable();
  return (enc ? 'e:' : 'p:') + (enc ? safeStorage.encryptString(v) : Buffer.from(v, 'utf8')).toString('base64');
}
function decSecret(v) {
  if (!v) return null;
  try {
    const buf = Buffer.from(v.slice(2), 'base64');
    return v.startsWith('e:') ? safeStorage.decryptString(buf) : buf.toString('utf8');
  } catch { return null; }
}

// ---------- Discord bot (only on the PC that hosts it) ----------
let bot = null, botStatus = { state: 'off' };
const BOT_PERMS = (268435456n | 16n | 536870912n | 1024n | 2048n | 16384n | 65536n | 131072n | 8192n | 274877906944n).toString();
function ownTickers() { return [...new Set(Object.values(data.accounts || {}).flat().map(h => String(h.symbol).toUpperCase()))]; }
// bot status on disk (no secrets) so the owner, or Claude, can check it's posting
let botStatusAt = 0;
function writeBotStatus(st) {
  if (Date.now() - botStatusAt < 15000) return; botStatusAt = Date.now();
  const b = data.botState || {};
  const out = { at: new Date().toISOString(), state: st.state, error: st.error || null, user: st.user || null, guild: st.guild || null,
    lastPost: st.lastPost ? new Date(st.lastPost).toISOString() : null, sources: st.sources || {},
    newsChannel: !!(b.channels && b.channels.news), followed: [...new Set(Object.values(b.subs || {}).flatMap(u => [...(u.manual || []), ...(u.auto || [])]))].sort() };
  try { fs.writeFileSync(path.join(process.resourcesPath, 'bot-status.json'), JSON.stringify(out, null, 2)); } catch {}
}
// ---------- the bot can run in the cloud instead (Railway): this PC hands over its memory and keeps the owner's tickers current ----------
const cloudKey = (token) => require('crypto').createHash('sha256').update('mm-cloud:' + token).digest('hex').slice(0, 40);
let cloudTimer = null;
async function cloudTick() {
  const token = decSecret(data.botTokenEnc), base = String(data.botCloudUrl || '').replace(/\/+$/, '');
  if (!base || !token || !data.botEnabled) return;
  const key = cloudKey(token), post = (p, body) => fetch(`${base}${p}?key=${key}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  try {
    const h = await (await fetch(`${base}/health`, { signal: AbortSignal.timeout(10000) })).json();
    if (!h.hasState) {   // first time: give the cloud bot everything this PC's bot knows, so nothing is made twice
      if (bot) { try { bot.stop(); } catch {} bot = null; }
      await new Promise(r => setTimeout(r, 3000));
      const r = await post('/import', { botState: data.botState || {}, alpaca: alpacaCreds(), ownerTickers: ownTickers() });
      if (!r.ok) throw new Error('hand-over failed: ' + r.status);
    }
    await post('/owner', { tickers: ownTickers(), alpaca: alpacaCreds() });
    const st = await (await fetch(`${base}/status?key=${key}`, { signal: AbortSignal.timeout(10000) })).json();
    if (bot) { try { bot.stop(); } catch {} bot = null; }   // only one copy of the bot may run
    botStatus = { ...st, cloud: true, cloudUrl: base, state: st.state === 'online' ? 'online (cloud)' : (st.state || 'starting') + ' (cloud)' };
  } catch (e) {
    botStatus = { state: 'cloud not responding', error: e.message, cloud: true, cloudUrl: base };
  }
  send('ui:bot', withInvite(botStatus)); writeBotStatus(botStatus);
}
function startBot() {
  if (bot) { try { bot.stop(); } catch {} bot = null; }
  clearInterval(cloudTimer); cloudTimer = null;
  const token = decSecret(data.botTokenEnc);
  if (!data.botEnabled || !token) { botStatus = { state: data.botEnabled ? 'needs token' : 'off' }; send('ui:bot', botStatus); return; }
  if (data.botCloudUrl) { cloudTick(); cloudTimer = setInterval(cloudTick, 5 * 60 * 1000); return; }
  data.botState = data.botState || {};
  try {
    bot = require('./src/bot.js').createBot({
      token,
      getAlpaca: () => alpacaCreds(),
      xBearer: decSecret(data.xBearerEnc),
      xAccounts: data.xAccounts || [],
      xDailyCap: data.xDailyCap || 200,
      getOwnTickers: ownTickers,
      getQuote: fetchQuote,
      getChart: (sym, range) => fetchChart(sym, range),
      renderPng,
      dataDir: process.resourcesPath,
      httpFetch: (u, i) => require('electron').net.fetch(u, i),
      state: data.botState,
      save,
      log: (...a) => console.log(...a),
      onStatus: (st) => { botStatus = st; send('ui:bot', withInvite(st)); writeBotStatus(st); }
    });
  } catch (e) { botStatus = { state: 'error', error: e.message }; send('ui:bot', botStatus); }
}
ipcMain.handle('bot:set', (_e, o) => {
  o = o || {};
  data.botEnabled = !!o.enabled;
  if (o.token) data.botTokenEnc = encSecret(String(o.token).trim());
  if (o.xBearer) data.xBearerEnc = encSecret(String(o.xBearer).trim());
  if (o.clearX) delete data.xBearerEnc;
  if (Array.isArray(o.xAccounts)) data.xAccounts = o.xAccounts.map(a => String(a).replace(/^@/, '').trim()).filter(a => /^\w{1,15}$/.test(a)).slice(0, 25);
  if (o.xDailyCap) data.xDailyCap = Math.max(10, Math.min(5000, Math.round(+o.xDailyCap)));
  if (typeof o.cloudUrl === 'string') { const u = o.cloudUrl.trim(); data.botCloudUrl = /^https:\/\/[\w.-]+(\/.*)?$/.test(u) ? u : ''; }
  save();
  startBot();
  return publicData();
});
function withInvite(st) {
  const id = st.userId || (data.botState && data.botState.appId);
  return { ...st, invite: id ? `https://discord.com/oauth2/authorize?client_id=${id}&scope=bot%20applications.commands&permissions=${BOT_PERMS}` : null };
}
ipcMain.handle('bot:status', () => withInvite(bot ? bot.status() : botStatus));

// ---------- weekly % for the Discord leaderboard (opt-in; only the % is sent, never shares or dollars) ----------
async function weeklyReturn() {
  const sh = {};
  for (const a of ACCOUNTS) for (const h of (data.accounts[a] || [])) if (+h.shares > 0) sh[h.symbol] = (sh[h.symbol] || 0) + +h.shares;
  let now = 0, then = 0;
  for (const sym of Object.keys(sh)) {
    const c = await fetchChart(sym, '1mo').catch(() => null);
    const pts = (c && c.points) || []; if (pts.length < 6) continue;
    const last = pts[pts.length - 1].v, wkAgo = pts[Math.max(0, pts.length - 6)].v;   // 5 trading days back
    now += sh[sym] * last; then += sh[sym] * wkAgo;
  }
  return then > 0 ? +(now / then - 1).toFixed(5) : null;
}

// ---------- stock info from Nasdaq (sector, dividends) and the earnings calendar; cached ----------
const todayET = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York' }).format(new Date());
async function nasdaq(p) {
  const r = await require('electron').net.fetch('https://api.nasdaq.com' + p, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) MidnightMarket', Accept: 'application/json' }, signal:globalThis.AbortSignal?.timeout?.(9000) });
  if (!r.ok) throw new Error('Nasdaq ' + r.status);
  return r.json();
}
const mdY = (s) => { const m = String(s || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };
// ---------- valuation numbers and analyst price target (Zacks) ----------
const zacksCache = {};
async function zacksGet(url, json) {
  const r = await require('electron').net.fetch(url, { headers: { 'User-Agent': UA, Accept: json ? 'application/json' : 'text/html', 'Accept-Language': 'en-US,en;q=0.9' }, signal:globalThis.AbortSignal?.timeout?.(9000) });
  if (!r.ok) throw new Error('Zacks ' + r.status);
  return json ? r.json() : r.text();
}
const zNum = (v) => { const n = parseFloat(String(v == null ? '' : v).replace(/[$,%\s]/g, '')); return isFinite(n) ? n : null; };
async function zacksStats(sym,epsOnly=false) {
  sym = String(sym || '').toUpperCase();
  const c = zacksCache[sym] || (data.zacksCache || {})[sym];
  if (c && Date.now() - c.at < 6 * 3600e3) return c;
  const out = { sym, at: Date.now(), eps: null, fpe: null, peg: null, mcap: null, target: null };
  const z = encodeURIComponent(sym);
  try {   // quick quote feed: forward P/E, earnings per share, market cap
    const j = ((await zacksGet(`https://quote-feed.zacks.com/index?t=${z}`, true)) || {})[sym] || {};
    const sg = (j.source && j.source.sungard) || {};
    out.fpe = zNum(j.pe_f1) || null;
    out.eps = zNum(sg.earnings);
    out.mcap = zNum(sg.market_cap) || null;
  } catch {}
  if (epsOnly) return out;
  try {   // quote page: PEG ratio (and market cap if the feed had none)
    const h = (await zacksGet(`https://www.zacks.com/stock/quote/${z}`)).replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
    const m = h.match(/PEG Ratio(?: More Info)? (-?[\d.,]+|NA)\b/i);
    if (m) out.peg = zNum(m[1]);
    if (!out.mcap) { const mc = h.match(/Market Cap ([\d.,]+) ?([BMT])\b/); if (mc) out.mcap = zNum(mc[1]) * { M: 1e6, B: 1e9, T: 1e12 }[mc[2]]; }
    if (out.fpe == null) { const f = h.match(/P\/E \(F1\)(?: More Info)? (-?[\d.,]+)\b/i); if (f) out.fpe = zNum(f[1]); }
  } catch {}
  try {   // price target page: the average of analysts' targets
    const h = (await zacksGet(`https://www.zacks.com/stock/research/${z}/price-target-stock-forecast`)).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    const m = h.match(/offered by (\d+) analysts?, the average price target for .{1,80}? comes to \$([\d,.]+)\. The forecasts range from a low of \$([\d,.]+) to a high of \$([\d,.]+)/i);
    if (m) out.target = { n: +m[1], avg: zNum(m[2]), low: zNum(m[3]), high: zNum(m[4]) };
  } catch {}
  zacksCache[sym] = out;
  data.zacksCache = { ...(data.zacksCache || {}), [sym]: out };
  save();
  return out;
}
ipcMain.handle('zacks:get', (_e, sym, epsOnly) => zacksStats(sym,epsOnly).catch(() => null));
const infoCache = {};
async function stockInfo(sym) {
  const c = infoCache[sym] || (data.infoCache || {})[sym];
  if (c && Date.now() - c.at < (c.unavailable ? 15*60e3 : 12*3600e3)) return c;
  const out = { sym, at: Date.now(), sector: null, industry: null, fund: false, annualDiv: null, upcoming: [], unavailable:true };
  for (const cls of ['stocks', 'etf', 'mutualfunds']) {
    try {
      const j = await nasdaq(`/api/quote/${encodeURIComponent(sym)}/summary?assetclass=${cls}`);
      const sd = j && j.data && j.data.summaryData; if (!sd) continue;
      out.fund = cls !== 'stocks';
      out.sector = out.fund ? 'Funds & ETFs' : (sd.Sector && sd.Sector.value) || null;
      out.industry = sd.Industry ? sd.Industry.value : null;
      try {
        const d = (await nasdaq(`/api/quote/${encodeURIComponent(sym)}/dividends?assetclass=${cls}`)).data || {};
        out.unavailable = false;
        const ad = parseFloat(String(d.annualizedDividend || '').replace(/[$,]/g, ''));
        out.annualDiv = isFinite(ad) && ad > 0 ? ad : null;
        const today = todayET();
        out.upcoming = (((d.dividends || {}).rows) || []).map(r => ({ ex: mdY(r.exOrEffDate), pay: mdY(r.paymentDate), amt: parseFloat(String(r.amount || '').replace(/[$,]/g, '')) }))
          .filter(r => r.ex && (r.ex >= today || (r.pay && r.pay >= today)) && isFinite(r.amt)).slice(0, 2);
      } catch {}
      break;
    } catch {}
  }
  if (out.unavailable && c) {
    if (!out.sector) { out.sector = c.sector; out.industry=c.industry; out.fund=c.fund; }
    const cachedAt = c.cachedAt || c.at;
    if (c.annualDiv && Date.now()-cachedAt < 7*864e5) {
      out.annualDiv=c.annualDiv; out.upcoming=c.upcoming||[]; out.cachedAt=cachedAt;
    }
  }
  infoCache[sym] = out;
  data.infoCache = { ...(data.infoCache || {}), [sym]: out };
  return out;
}
ipcMain.handle('info:get', async (_e, syms) => {
  const out = {};
  const queue = [...new Set(syms || [])].slice(0,60);
  await Promise.all(Array.from({length:Math.min(4,queue.length)}, async () => {
    while (queue.length) {
      const sym = queue.shift();
      try { out[sym] = await stockInfo(sym); } catch {}
    }
  }));
  save();
  return out;
});
let earnCache = { at: 0, map: {} };
ipcMain.handle('earnings:get', async () => {
  if (Date.now() - earnCache.at < 6 * 3600e3) return earnCache.map;
  const map = {}; const start = new Date(todayET() + 'T12:00:00Z');
  for (let k = 0; k < 10; k++) {
    const d = new Date(start); d.setUTCDate(d.getUTCDate() + k);
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue;
    const ds = d.toISOString().slice(0, 10);
    try {
      const rows = (((await nasdaq(`/api/calendar/earnings?date=${ds}`)).data || {}).rows) || [];
      for (const r of rows) { const s = String(r.symbol || '').toUpperCase(); if (s && !map[s]) map[s] = { d: ds, time: /pre/i.test(r.time || '') ? 'before open' : /after/i.test(r.time || '') ? 'after close' : '' }; }
    } catch {}
  }
  earnCache = { at: Date.now(), map };
  return map;
});

// ---------- chart cards for the Discord bot: render HTML in a hidden window and capture it as a PNG ----------
async function renderPng(html, w, h) {
  const { BrowserWindow: BW } = require('electron');
  const pw = new BW({ show: false, width: w, height: h, useContentSize: true, frame: false, webPreferences: { offscreen: true, javascript: false } });
  try {
    await pw.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64'));
    await new Promise(r => setTimeout(r, 200));
    const img = await pw.webContents.capturePage({ x: 0, y: 0, width: w, height: h });
    return img.resize({ width: w, height: h }).toPNG();
  } finally { pw.destroy(); }
}

// ---------- link this widget to the Midnight Market Discord (tickers only) ----------
let lastSync = { key: null, at: 0 };
async function syncDiscord(force) {
  const link = data.discordLink;
  if (!link || data.discordShare === false) return { ok: false };
  const tickers = ownTickers().sort();
  const share = data.discordShareReturns === true;
  const key = tickers.join(',') + (share ? '|wk' : '');
  // with the weekly leaderboard on, refresh the % every 2 hours; otherwise only when tickers change (or every 6 hours)
  if (!force && key === lastSync.key && Date.now() - lastSync.at < (share ? 2 : 6) * 3600e3) return { ok: true, skipped: true };
  const wk = share ? await weeklyReturn().catch(() => null) : null;
  const r = await fetch(link.w, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'Midnight Market widget', content: JSON.stringify({ mm: 1, u: link.u, t: link.t, tickers, wk }) }) });
  if (!r.ok) throw new Error('Discord said ' + r.status + (r.status === 404 ? ' (the link expired; run /link again)' : ''));
  lastSync = { key, at: Date.now() };
  return { ok: true, count: tickers.length };
}
ipcMain.handle('discord:link', async (_e, code) => {
  try {
    const m = String(code || '').trim().match(/^MM1-([A-Za-z0-9_-]+)$/);
    if (!m) throw new Error('That doesn\'t look like a link code. Type /link in the Midnight Market Discord to get one.');
    const j = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'));
    if (!/^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/[\w-]+$/.test(j.w || '') || !/^\d+$/.test(j.u || '') || !j.t) throw new Error('That link code is damaged. Copy it again from Discord.');
    data.discordLink = { w: j.w, u: j.u, t: j.t };
    data.discordShare = true;
    save();
    const res = await syncDiscord(true);
    return { ok: true, count: res.count, store: publicData() };
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.on('log:error', (_e, msg) => { recentErrors.push(new Date().toISOString().slice(11, 19) + ' screen: ' + String(msg).slice(0, 300)); if (recentErrors.length > 30) recentErrors.shift(); });
// "Report a problem": opens a help ticket in Discord through the same link, with the version, device and recent errors
ipcMain.handle('discord:report', async (_e, text) => {
  try {
    const link = data.discordLink;
    if (!link) throw new Error('Link Discord first.');
    const m = (() => { try { return require('./manifest.json'); } catch { return {}; } })();
    const report = { text: String(text || '').slice(0, 800), version: `${m.name || '?'} (build ${m.version || '?'})`,
      device: `${process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'Mac' : process.platform} ${require('os').release()} ${process.arch}`,
      errors: recentErrors.slice(-6).map(e => e.slice(0, 150)) };
    let body = JSON.stringify({ mm: 1, u: link.u, t: link.t, report });
    while (body.length > 1990 && report.errors.length) { report.errors.shift(); body = JSON.stringify({ mm: 1, u: link.u, t: link.t, report }); }
    const r = await fetch(link.w, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'Midnight Market widget', content: body }) });
    if (!r.ok) throw new Error('Discord said ' + r.status + (r.status === 404 ? ' (the link expired; run /link again)' : ''));
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('discord:unlink', () => { delete data.discordLink; save(); return publicData(); });
setInterval(() => { syncDiscord(false).catch(() => {}); }, 30 * 60 * 1000);

// ---------- store ----------
function publicData() {
  const { alpacaSecretEnc, alpacaSecretPlain, botTokenEnc, xBearerEnc, discordLink, botState, ...pub } = data;
  pub.displayName = typeof APP_NAME === 'string' ? APP_NAME : 'Midnight Market';
  pub.botHasToken = !!botTokenEnc;
  pub.botHasX = !!xBearerEnc;
  pub.discordLinked = !!discordLink;
  return pub;
}
ipcMain.handle('store:get', () => publicData());
ipcMain.handle('store:set', (_e, patch) => {
  const { alpacaSecretEnc, alpacaSecretPlain, alpacaKeyId, hasAlpaca, botTokenEnc, xBearerEnc, discordLink, botState,
          botEnabled, botHasToken, botHasX, discordLinked, ...safe } = patch || {};  // secrets only via their own handlers
  if (safe.accounts) {
    safe.accounts = { ...safe.accounts };
    for (const a of ACCOUNTS) if (rolledFrom[a] && safe.accounts[a] && JSON.stringify(safe.accounts[a]) === rolledFrom[a]) safe.accounts[a] = data.accounts[a];
  }
  const accountsChanged = safe.accounts && JSON.stringify(safe.accounts) !== JSON.stringify(data.accounts);
  const prevAccounts = data.accounts || {};
  data = { ...data, ...safe };
  if (accountsChanged) {
    data.holdingsAsOf = { ...(data.holdingsAsOf || {}) };
    for (const a of ACCOUNTS) if (JSON.stringify((safe.accounts || {})[a]) !== JSON.stringify(prevAccounts[a])) data.holdingsAsOf[a] = todayET();
    syncDiscord(false).catch(() => {}); if (bot) bot.syncOwner();
  }
  if ('discordShareReturns' in safe) syncDiscord(true).catch(() => {});
  applySettings();
  save();
  rebuildTrayMenu();
  return publicData();
});

// ---------- window ----------
ipcMain.on('win:setBounds', (_e, b) => {
  if (!win) return;
  const cur = win.getBounds();
  const nb = {
    x: Math.round(b.x ?? cur.x),
    y: Math.round(b.y ?? cur.y),
    width: Math.max(MIN_W, Math.round(b.width ?? cur.width)),
    height: Math.max(MIN_H, Math.round(b.height ?? cur.height))
  };
  if (b.keepOnScreen) {
    const wa = screen.getDisplayMatching(cur).workArea;
    nb.width = Math.min(nb.width, wa.width); nb.height = Math.min(nb.height, wa.height);
    nb.x = Math.max(wa.x, Math.min(nb.x, wa.x + wa.width - nb.width));
    nb.y = Math.max(wa.y, Math.min(nb.y, wa.y + wa.height - nb.height));
  }
  win.setBounds(nb);
  // Fallback: some Windows builds ignore programmatic resizes on non-resizable windows.
  const after = win.getBounds();
  if (after.width !== nb.width || after.height !== nb.height) {
    win.setResizable(true); win.setBounds(nb); win.setResizable(false);
  }
});
ipcMain.handle('win:getBounds', () => win ? win.getBounds() : null);
ipcMain.on('win:menu', () => { if (win) buildContextMenu().popup({ window: win }); });
ipcMain.on('win:hide', () => win && win.hide());
ipcMain.on('app:quit', () => app.quit());

function applySettings() {
  if (!win) return;
  if (data.alwaysOnTop) win.setAlwaysOnTop(true, 'floating');
  else win.setAlwaysOnTop(false);   // normal window: other apps cover it, like a widget on the desktop
  if (process.platform === 'darwin') win.setVisibleOnAllWorkspaces(!!data.alwaysOnTop);   // Mac: only follow you to every desktop when Keep on Top is on
  win.setMovable(!data.locked);
  const loginOpts = { openAtLogin: !!data.launchAtLogin };
  if (!app.isPackaged) return;
  try { app.setLoginItemSettings(loginOpts); } catch {}
}

function send(channel, payload) { if (win) win.webContents.send(channel, payload); }

const PRESETS = { Small: [200, 200], Medium: [380, 300], Large: [380, 470], Tall: [380, 680] };

function menuTemplate() {
  return [
    { label: 'Settings…', click: () => { win.show(); send('ui:edit'); } },
    { label: 'Edit Holdings…', click: () => { win.show(); send('ui:edit', 'holdings'); } },
    { label: 'Refresh Now', click: () => send('ui:refresh') },
    { label: `Check for Updates (${localVersionName()})`, click: () => checkForUpdates(true) },
    { type: 'separator' },
    { label: 'Account', submenu: [['individual', 'Individual'], ['roth', 'Roth IRA'], ['watch', 'Watchlist']].map(([k, l]) => ({
        label: l, type: 'radio', checked: data.activeAccount === k, click: () => send('ui:account', k)
      })) },
    { label: 'Size Preset', submenu: Object.entries(PRESETS).map(([l, [w, h]]) => ({
        label: `${l}  (${w} × ${h})`, click: () => send('ui:preset', { width: w, height: h })
      })) },
    { label: 'OLED Black Theme', type: 'checkbox', checked: data.theme === 'oled',
      click: (i) => { data.theme = i.checked ? 'oled' : 'default'; save(); send('ui:settings', publicData()); } },
    { label: 'Keep on Top', type: 'checkbox', checked: !!data.alwaysOnTop,
      click: (i) => { data.alwaysOnTop = i.checked; applySettings(); save(); send('ui:settings', publicData()); } },
    { label: 'Lock Position && Size', type: 'checkbox', checked: !!data.locked,
      click: (i) => { data.locked = i.checked; applySettings(); save(); send('ui:settings', publicData()); } },
    { label: 'Start with Windows', type: 'checkbox', checked: !!data.launchAtLogin,
      click: (i) => { data.launchAtLogin = i.checked; applySettings(); save(); send('ui:settings', publicData()); } },
    { type: 'separator' },
    { label: 'Hide Widget', click: () => win.hide() },
    { label: 'Quit', click: () => app.quit() }
  ];
}
function buildContextMenu() { return Menu.buildFromTemplate(menuTemplate()); }

function rebuildTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show Widget', click: () => { win.show(); win.focus(); } },
    { type: 'separator' },
    ...menuTemplate()
  ]));
}

function createWindow() {
  const wa = screen.getPrimaryDisplay().workArea;
  const w = Math.max(MIN_W, data.width || 380), h = Math.max(MIN_H, data.height || 470);
  let { x, y } = data.position || {};
  const onScreen = x != null && screen.getAllDisplays().some(d =>
    x >= d.workArea.x - 50 && x < d.workArea.x + d.workArea.width - 50 &&
    y >= d.workArea.y - 50 && y < d.workArea.y + d.workArea.height - 50);
  if (!onScreen) { x = wa.x + wa.width - w - 24; y = wa.y + 24; }

  win = new BrowserWindow({
    x, y, width: w, height: h,
    frame: false,
    transparent: true,
    resizable: false,          // resizing is done with the widget's own edge/corner handles
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    backgroundColor: '#00000000',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });

  // links (like the Discord invite) open in the normal web browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) require('electron').shell.openExternal(url);
    return { action: 'deny' };
  });
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.webContents.on('did-finish-load', () => win.setTitle(APP_NAME));
  win.once('ready-to-show', () => { applySettings(); win.showInactive(); });
  win.webContents.once('did-finish-load', () => {
    if (data.updatedTo) { const v = data.updatedTo; delete data.updatedTo; save(); setTimeout(() => send('ui:toast', `Updated to ${/^v/.test(String(v)) ? v : 'v' + v}`), 1200); }
  });

  let t;
  const remember = () => {
    clearTimeout(t);
    t = setTimeout(() => {
      if (!win) return;
      const b = win.getBounds();
      data.position = { x: b.x, y: b.y };
      if (!editing) { data.width = b.width; data.height = b.height; }
      save();
    }, 300);
  };
  win.on('move', remember);
  win.on('resize', remember);
  win.on('closed', () => { win = null; });
}

// the editor temporarily enlarges the window; don't persist that size
let editing = false;
ipcMain.on('ui:editing', (_e, v) => { editing = !!v; });

function createTray() {
  let img = nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png'));
  if (process.platform === 'darwin' && !img.isEmpty()) img = img.resize({ width: 18, height: 18 });   // menu bar size
  tray = new Tray(img);
  tray.setToolTip(APP_NAME);
  tray.on('click', () => { if (!win) return; win.isVisible() ? win.hide() : (win.show(), win.focus()); });
  rebuildTrayMenu();
}

// ---------- auto-update from GitHub ----------
// Only this repository can update the widget. Files are checked against SHA-256
// hashes in manifest.json before anything is replaced.
// The GitHub account was renamed; try the new address first and keep the old one as a fallback.
const UPDATE_BASES = ['https://raw.githubusercontent.com/MidnightMarketApp/stock-widget/main/',
                      'https://raw.githubusercontent.com/XXgamerman46XX/stock-widget/main/'];
let UPDATE_BASE = UPDATE_BASES[0];
const UPDATE_EVERY_MS = 10 * 60 * 1000;
const ALLOWED_FILE = /^(main\.js|preload\.js|package\.json|src\/[A-Za-z0-9_.-]+\.(html|css|js)|assets\/[A-Za-z0-9_.-]+\.(png|ico))$/;
const crypto = require('crypto');

// the version people see, like v1.0.1 (the build number keeps counting up for the updater)
function localVersionName() {
  if (!app.isPackaged) return 'v' + app.getVersion() + ' dev';
  try { const m = JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8')); return m.name ? 'v' + m.name : 'v' + (m.version || 0); }
  catch { return 'v0'; }
}
function localVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8')).version || 0; }
  catch { return 0; }
}

let updating = false, selfUpdating = false;
// quit and start the new version; the new copy waits for this one to finish closing (see the single-instance check)
function restartApp() {
  saveNow();
  const args = process.argv.slice(1).filter(a => a !== '--after-update');
  app.relaunch({ args: [...args, '--after-update'] });
  app.exit(0);
}
async function checkForUpdates(manual) {
  if (!app.isPackaged) {
    if (manual) send('ui:toast', 'Updates are disabled when running from source.');
    return;
  }
  if (updating) return;
  updating = true;
  try {
    // GitHub's raw files can be up to 5 minutes stale, so ask for the newest commit and read files from that exact
    // commit (never stale). If the GitHub API is unavailable (rate limit, offline), fall back to the branch address.
    let r = null;
    for (const owner of ['MidnightMarketApp', 'XXgamerman46XX']) {
      try {
        const c = await fetch(`https://api.github.com/repos/${owner}/stock-widget/commits/main`,
          { headers: { Accept: 'application/vnd.github.sha', 'User-Agent': 'MidnightMarket' }, cache: 'no-store' });
        const sha = c.ok ? (await c.text()).trim() : '';
        if (!/^[0-9a-f]{40}$/.test(sha)) continue;
        const base = `https://raw.githubusercontent.com/${owner}/stock-widget/${sha}/`;
        r = await fetch(base + 'manifest.json', { cache: 'no-store' });
        if (r.ok) { UPDATE_BASE = base; break; }
      } catch { r = null; }
    }
    if (!r || !r.ok) for (const base of UPDATE_BASES) {
      try { r = await fetch(base + 'manifest.json?t=' + Date.now(), { cache: 'no-store' }); } catch { r = null; }
      if (r && r.ok) { UPDATE_BASE = base; break; }
    }
    if (!r || !r.ok) throw new Error('HTTP ' + (r ? r.status : 'offline'));
    const manifest = await r.json();
    const cur = localVersion();
    if (!(manifest.version > cur)) { if (manual) send('ui:toast', `Up to date (${localVersionName()})`); return; }
    if (!Array.isArray(manifest.files) || !manifest.files.length) throw new Error('bad manifest');

    // download + verify everything first
    const staged = [];
    for (const f of manifest.files) {
      if (!ALLOWED_FILE.test(f.path) || !/^[a-f0-9]{64}$/.test(f.sha256)) throw new Error('rejected file ' + f.path);
      const fr = await fetch(UPDATE_BASE + f.path + (/\/[0-9a-f]{40}\/$/.test(UPDATE_BASE) ? '' : '?v=' + manifest.version), { cache: 'no-store' });
      if (!fr.ok) throw new Error(`HTTP ${fr.status} for ${f.path}`);
      const buf = Buffer.from(await fr.arrayBuffer());
      const hash = crypto.createHash('sha256').update(buf).digest('hex');
      if (hash !== f.sha256) throw new Error('hash mismatch for ' + f.path);
      staged.push({ dest: path.join(__dirname, ...f.path.split('/')), buf });
    }
    // then swap files in and reopen the widget on the new version ourselves
    let oldHashes = {};
    try { for (const f of JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8')).files || []) oldHashes[f.path] = f.sha256; } catch {}
    const needsRestart = manifest.files.some(f => /^(main\.js|preload\.js|src\/bot\.js|src\/ws-lite\.js)$/.test(f.path) && oldHashes[f.path] !== f.sha256);
    selfUpdating = true;
    for (const s of staged) {
      fs.mkdirSync(path.dirname(s.dest), { recursive: true });
      fs.writeFileSync(s.dest + '.new', s.buf);
      fs.renameSync(s.dest + '.new', s.dest);
    }
    fs.writeFileSync(path.join(__dirname, 'manifest.json'), JSON.stringify(manifest, null, 2));
    data.updatedTo = manifest.name ? 'v' + manifest.name : 'v' + manifest.version; saveNow();          // the reopened widget shows "Updated to vN"
    setTimeout(() => {
      if (needsRestart) restartApp();
      else if (win) { win.webContents.reloadIgnoringCache(); setTimeout(() => { selfUpdating = false; }, 3000); }
    }, 400);
  } catch (e) {
    console.error('update check failed', e);
    if (manual) send('ui:toast', 'Update check failed: ' + e.message);
  } finally { updating = false; }
}
ipcMain.handle('app:version', () => localVersionName());
// small saved caches (like the portfolio chart's live samples) so they survive restarts
const kvPath = (k) => /^[a-z0-9-]{1,40}$/.test(String(k)) ? path.join(app.getPath('userData'), 'cache-' + k + '.json') : null;
ipcMain.handle('kv:get', (_e, k) => { const p = kvPath(k); if (!p) return null; try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } });
ipcMain.handle('kv:set', (_e, k, v) => { const p = kvPath(k); if (!p) return false; try { fs.writeFileSync(p, JSON.stringify(v)); return true; } catch { return false; } });
ipcMain.on('app:checkUpdates', () => checkForUpdates(true));

// ---------- live updates: reload when files in this folder change ----------
function watchForUpdates() {
  let t, restart = false;
  const trigger = (needsRestart) => {
    restart = restart || needsRestart;
    clearTimeout(t);
    t = setTimeout(() => {
      if (selfUpdating) { restart = false; return; }   // the updater reopens the widget itself
      if (restart) restartApp();
      else if (win) win.webContents.reloadIgnoringCache();
      restart = false;
    }, 900);
  };
  try {
    fs.watch(path.join(__dirname, 'src'), { recursive: true }, () => trigger(false));
    fs.watch(__dirname, (_ev, file) => {
      if (/^(main|preload)\.js$/.test(file || '')) trigger(true);
    });
  } catch (e) { console.error('watch failed', e); }
}

function gotLock() {
  if (app.requestSingleInstanceLock()) return true;
  if (!process.argv.includes('--after-update')) return false;
  // just relaunched after an update: the old copy may still be closing, so keep trying for a few seconds
  const until = Date.now() + 8000;
  while (Date.now() < until) {
    const t = Date.now() + 250; while (Date.now() < t) {}   // short wait (main process, before anything is loaded)
    if (app.requestSingleInstanceLock()) return true;
  }
  return false;
}
if (!gotLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { win.show(); win.focus(); } });
  app.on('activate', () => { if (win) { win.show(); win.focus(); } });   // Mac: opening the app again shows the widget
  app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId('com.stockwidget.app');
    if (process.platform === 'darwin' && app.dock) app.dock.hide();   // Mac: lives in the menu bar like a widget, no Dock icon
    data = load();
    createWindow();
    createTray();
    watchForUpdates();
    watchDownloads();
    setTimeout(startBot, 3000);
    setTimeout(() => syncDiscord(false).catch(() => {}), 8000);
    setTimeout(() => checkForUpdates(false), 15000);
    setInterval(() => checkForUpdates(false), UPDATE_EVERY_MS);
  });
  app.on('window-all-closed', (e) => e.preventDefault && e.preventDefault());
}
