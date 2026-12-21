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

const accountDesktop = true;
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

let license, accountHost, showSetup=false;
const widgetURL=require('node:url').pathToFileURL(path.join(__dirname,'src','account.html')).href;
const isWidget=e=>!!license?.valid()&&!!win&&!win.isDestroyed()&&e?.sender===win.webContents&&
  e.senderFrame===win.webContents.mainFrame&&e.senderFrame?.url===widgetURL;
const widgetIPC={
  handle:(name,fn)=>ipcMain.handle(name,(e,...args)=>isWidget(e)?fn(e,...args):{error:'denied'}),
  on:(name,fn)=>ipcMain.on(name,(e,...args)=>{if(isWidget(e))return fn(e,...args)})
};


// ---------- persistence ----------
const storePath = () => path.join(app.getPath('userData'), 'widget-data.json');
function load() {
  let d;
  try {
    const saved=JSON.parse(fs.readFileSync(storePath(),'utf8'));
    if(accountDesktop){
      const legacy=Array.isArray(saved?.holdings);
      if(!legacy&&!ACCOUNTS.every(a=>Array.isArray(saved?.accounts?.[a])))throw Error('invalid portfolio');
      for(const key of ['watchlist','alerts','history','trades','dividends'])
        if(Object.hasOwn(saved,key)&&!Array.isArray(saved[key]))throw Error('invalid portfolio');
    }
    d={...DEFAULTS,...saved};
  }catch(e){
    if(accountDesktop&&e.code!=='ENOENT'){
      dialog.showErrorBox('Midnight Market could not open your portfolio',
        'The local file and cloud backup were left untouched. Check file access or restore a working copy, then reopen the widget.\n\n'+storePath());
      return null;
    }
    d={...DEFAULTS,autoImport:app.isPackaged};
  }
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

widgetIPC.handle('quotes:fetch', async (_e, symbols) => {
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
widgetIPC.handle('chart:fetch', (_e, symbol, range) => fetchChart(symbol, range));

widgetIPC.on('notify', (_e, { title, body }) => {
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
  if (head.some(h => /^(run date|trade date|settlement date|action|transaction type|status|order\b.*|date placed|filled\b.*|execution\b.*|side|buy\/sell)$/i.test(h)))
    throw new Error('This looks like activity or orders. Choose the current Positions CSV to replace holdings.');
  if (iAvg < 0 && iTot < 0 && !head.some(h => /^(current value|last price|market value|average cost|cost basis)( \(\$\))?$/.test(h)))
    throw new Error('Choose the full Fidelity Positions CSV with current balances or cost basis.');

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
  const status = col(/^(status|order status)$/);
  const out = [], divs = [];
  out.excluded = 0;
  out.divs = divs;
  for (const r of rows.slice(hi + 1)) {
    const m = String(r[iDate] || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (!m) continue;
    const day = m[3]+'-'+m[1].padStart(2,'0')+'-'+m[2].padStart(2,'0');
    const stamp = Date.parse(day+'T00:00:00Z');
    if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0,10)!==day) { out.excluded++; continue; }
    const sym = String(r[iSym] || '').trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(sym) || sym.endsWith('**')) continue;   // cash, money market, options, CUSIPs
    const act = String(r[iAct] || '').trim();
    if (/money market|core position/i.test(act + ' ' + (iDesc >= 0 ? r[iDesc] : '')) || /^[A-Z]{3}XX$/.test(sym)) continue;   // cash sweep (SPAXX etc.)
    if (/split/i.test(act)) continue;                                          // chart prices are already split-adjusted
    if (/\b(pending|open order|cancel(?:led|ed)?|rejected|expired|unfilled|reversal|correction|short sale|sold short|buy to cover)\b/i.test(act) ||
        (status>=0 && !/^(filled|executed|completed|settled|posted)$/i.test(String(r[status]||'').trim()))) {
      out.excluded++; continue;
    }
    let qty = num(r[iQty]);
    if (/dividend received|interest earned|cap gain/i.test(act) && iAmt >= 0 && num(r[iAmt]) > 0) {   // cash dividends, for the dividend tracker
      const kind = /cap gain/i.test(act) ? 'Capital gain' : /interest/i.test(act) ? 'Interest' : 'Dividend';
      divs.push({ kind, d: `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`, sym, amt: num(r[iAmt]),
        acct: [iAcct >= 0 ? r[iAcct] : '', iNum >= 0 ? r[iNum] : ''].join(' ').trim(), num: iNum >= 0 ? String(r[iNum] || '').trim() : '' });
      continue;
    }
    if (!qty || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(String(r[iQty]).replace(/,/g,'').trim()) || !+qty.toFixed(6)) { out.excluded++; continue; }
    if (!/^(?:YOU )?(?:BOUGHT|SOLD|BUY|SELL|REDEMPTION|REINVEST(?:MENT|ED)?)\b/i.test(act)) { out.excluded++; continue; }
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
// Included verbatim in the desktop main process and native iPhone web host.
// A snapshot date is inclusive. A date reached by importing fills is not a
// snapshot: another fill on that day, or between those dates, can arrive later.
function applyTrades(first, fallback, rest = []) {
  const batches = [first, ...rest];
  const accounts = ['individual', 'roth'];
  const label = a => a === 'roth' ? 'Roth IRA' : 'Individual';
  const asOf = { ...data.holdingsAsOf };
  const floor = { ...data.activitySince };
  const prior = data.trades || [];
  const cash = data.dividends || [];
  const cutoff = {}, recent = [], received = [], incoming = [], ids = {};
  let excluded = 0, ambiguous = false;

  // An export may contain both accounts. A single unidentified account
  // belongs to the selected tab. Do not infer a tab from an account number.
  for (const batch of batches) {
    const rows = [...batch, ...(batch.divs || [])];
    const single = new Set(rows.map(t => t.acct)).size === 1;
    const account = t => /roth/i.test(t.acct) ? 'roth' :
      /individual|brokerage|joint/i.test(t.acct) ? 'individual' :
      single && fallback === 'roth' ? 'roth' : 'individual';
    const file = { fills: [], payouts: [] };
    excluded += batch.excluded || 0;
    for (const t of batch) {
      const a = account(t);
      const row = {a, d:t.d, sym:t.sym, qty:t.qty, price:t.price, amt:t.amt, act:t.act, n:t.num || ''};
      file.fills.push(row);
      if (row.n) (ids[a] ||= new Set()).add(row.n);
      if (t.d > (cutoff[a] || '')) cutoff[a] = t.d;
    }
    for (const t of batch.divs || []) {
      file.payouts.push({a:account(t), d:t.d, sym:t.sym, amt:t.amt, n:t.num || '', kind:t.kind || 'Payout'});
    }
    incoming.push(file);
  }
  if (!Object.keys(cutoff).length && !incoming.some(f => f.payouts.length)) return null;

  // Multiple Fidelity accounts can share one tab. An export of just one
  // must not erase the others' receipts or rewind the snapshot date.
  // Identity hints stay on-device. A restored history has no numbers.
  for (const a of Object.keys(ids)) {
    const known = prior.filter(t => t.a===a && t.n);
    if (known.length && !known.some(t => ids[a].has(t.n))) {
      return 'No changes. The account in this file differs from your saved '+label(a)+' history. Check the account or import a combined report.';
    }
  }
  const trades = prior.map(t=>({...t})), payouts = cash.slice();
  const uncertain = new Set();
  for (const a of Object.keys(cutoff)) {
    if (!asOf[a]) {
      asOf[a] = cutoff[a];
      floor[a] = asOf[a];
      uncertain.add(a);
    } else if (!floor[a] || floor[a] > asOf[a]) {
      // A legacy date cannot tell us whether the user already entered these
      // shares. Never replay it automatically when upgrading.
      floor[a] = asOf[a];
    }
  }

  // Match occurrence counts per file. Two identical fills in the same
  // export count twice, but importing that export again adds nothing.
  // Keep rows omitted by a partial report, including inside its date span.
  // The same fill may return without account number, price or fee detail.
  const index = (rows, key) => {
    const map = new Map();
    for (const row of rows) {
      const k = key(row);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(row);
    }
    return map;
  };
  const side = t => [t.a,t.d,t.sym,Math.sign(t.qty),/reinvest/i.test(t.act)].join('|');
  const fillKey = t => side(t) + '|' + t.qty;
  const payoutKey = t => [t.a,t.d,t.sym,t.amt,/capital/i.test(t.kind)].join('|');
  const seen = index(trades, fillKey), paid = index(payouts, payoutKey);
  for (const file of incoming) {
    const merge = (rows, key, known, all, added) => {
      for (const [k, group] of index(rows, key)) {
        const old = known.get(k) || [];
        if (group.length <= old.length) {
          if (key === fillKey && group.some(t => t.price != null &&
              !old.some(u => u.price == null || u.price === t.price))) ambiguous = true;
          continue;
        }
        // Prefer exact matches before allowing a changed price/fee on an
        // existing row. A richer re-export alone must not increase shares.
        const outstanding = group.slice();
        for (const t of old) {
          const i = outstanding.findIndex(u => u.price === t.price && u.amt === t.amt);
          outstanding.splice(i < 0 ? 0 : i, 1);
        }
        known.set(k, old.concat(outstanding));
        for (const t of outstanding) { all.push(t); added.push(t); }
      }
    };
    merge(file.fills, fillKey, seen, trades, recent);
    merge(file.payouts, payoutKey, paid, payouts, received);
  }
  const byDate = (a,b) => a.d.localeCompare(b.d);
  const changes = [], unresolved = new Set();
  const round = n => +n.toFixed(6);
  for (const a of Object.keys(cutoff)) {
    const prev = data.accounts?.[a] || [];
    const next = new Map(prev.map(h => [h.symbol,{...h}]));
    const touched = new Set();
    // Downloads can be newest first. Cover same-day sales with purchases
    // before checking for negative holdings.
    const pending = trades.filter(t => t.a===a && t.pendingShares && t.d>floor[a]);
    const sorted = pending.concat(recent.filter(t => t.a === a))
      .sort((u,v) => byDate(u,v) || Math.sign(v.qty)-Math.sign(u.qty));
    // Apply all new fills for one ticker together or leave them pending.
    // A later export can contain the missing buy that covers an earlier sale.
    const balance = new Map(), blocked = new Set();
    for (const t of sorted) {
      if (t.d <= floor[a]) continue;
      const qty = round((balance.get(t.sym) ?? next.get(t.sym)?.shares ?? 0) + t.qty);
      if (qty < 0) blocked.add(t.sym);
      balance.set(t.sym,qty);
    }
    for (const t of sorted) {
      if (t.d <= floor[a]) { uncertain.add(a); continue; }
      if (blocked.has(t.sym)) { t.pendingShares=true; unresolved.add(t.sym); continue; }
      delete t.pendingShares;
      const h = next.get(t.sym) || {symbol:t.sym,shares:0,cost:null};
      const before = h.shares, after = round(before + t.qty);
      if (t.qty > 0 && !/reinvest/i.test(t.act || '')) {
        const spent = t.amt < 0 ? -t.amt : t.price > 0 ? t.qty*t.price : null;
        h.cost = (before === 0 || h.cost != null) && spent != null ?
          +(((h.cost || 0)*before + spent)/after).toFixed(4) : null;
      }
      h.shares = after;
      if (after) next.set(t.sym, h); else next.delete(t.sym);
      touched.add(t.sym);
    }
    asOf[a] = cutoff[a] > asOf[a] ? cutoff[a] : asOf[a];
    if (!touched.size) continue;
    rolledFrom[a] = JSON.stringify(prev);
    data.accounts[a] = [...next.values()];
    for (const sym of touched) {
      const before = prev.find(h => h.symbol === sym)?.shares || 0;
      const after = next.get(sym)?.shares || 0;
      if (before !== after) changes.push(label(a)+' '+sym+' '+before+' → '+after);
    }
  }
  data.trades = trades.sort(byDate);
  data.dividends = payouts.sort(byDate);
  data.holdingsAsOf = asOf;
  data.activitySince = floor;
  save();
  if (changes.length) { syncDiscord(false).catch(() => {}); if (bot) bot.syncOwner(); }
  const parts = [changes.length ? 'Updated shares · '+changes.slice(0,4).join(', ')+(changes.length>4?'…':'.') : 'Share counts unchanged.'];
  if (recent.length || received.length) {
    parts.push('Added '+[recent.length && recent.length+' trade'+(recent.length===1?'':'s'),
      received.length && received.length+' payout'+(received.length===1?'':'s')].filter(Boolean).join(' and ')+' to history.');
  } else if (!ambiguous) parts.push('Already in history.');
  if (excluded) parts.push('Skipped '+excluded+' unsupported or unfilled rows.');
  if (unresolved.size) {
    parts.push('Sales exceed available shares for '+[...unresolved].slice(0,4).join(', ')+'. Import the missing purchases or current Positions CSV.');
  } else if (ambiguous) {
    parts.push('Some same-day trades look alike. Import the full day together or check your Positions CSV.');
  } else if (uncertain.size || (!changes.length && Object.keys(cutoff).length)) {
    parts.push(uncertain.size ? 'Some trades may already be in your holdings. Compare with a current Positions CSV.' :
      'If shares are missing, compare with a current Positions CSV.');
  }
  return parts.join(' ');
}

widgetIPC.handle('import:activity', async (_e, fallback) => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose your Fidelity history CSV files (you can pick several)',
    defaultPath: app.getPath('downloads'),
    filters: [{ name: 'CSV', extensions: ['csv'] }],
    properties: ['openFile', 'multiSelections']
  });
  if (r.canceled || !r.filePaths.length) return { canceled: true };
  const batches = [];
  for (const f of r.filePaths) {
    try {
      const list = parseFidelityActivity(fs.readFileSync(f, 'utf8'));
      if (list.length || list.divs.length) batches.push(list);
    } catch {}
  }
  if (!batches.length) return {error:'No completed trades or payouts found. Choose Fidelity Activity & Orders → History, or use a current Positions CSV to update shares.'};
  const summary = applyTrades(batches[0], fallback, batches.slice(1));
  const skipped = r.filePaths.length - batches.length;
  return {summary:summary+(skipped ? ' Skipped '+skipped+' file(s).' : ''), store:publicData()};
});
widgetIPC.handle('trades:clear', () => {
  data.trades = []; data.dividends = []; data.holdingsAsOf = {}; data.activitySince = {};
  for (const a of ACCOUNTS) delete rolledFrom[a];
  save(); return publicData();
});

widgetIPC.handle('import:fidelity', async () => {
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
  if(!license?.valid())return;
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
    send('ui:imported', { store: publicData(), summary, activity:true });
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
  data.holdingsAsOf = { ...(data.holdingsAsOf || {}) }; for (const b of Object.keys(incoming)) {
    data.holdingsAsOf[b] = todayET();
    delete data.activitySince?.[b]; delete rolledFrom[b];
  }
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
widgetIPC.handle('alpaca:set', (_e, { id, secret }) => {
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
widgetIPC.handle('overnight:fetch', (_e, symbols) => fetchOvernight(symbols));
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
widgetIPC.handle('overnight:bars', (_e, symbols, sinceMs, timeframe) => fetchOvernightBars(symbols || [], sinceMs, timeframe).catch(() => ({})));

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
  if(!license?.valid())return;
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
  if(!license?.valid())return;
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
widgetIPC.handle('bot:set', (_e, o) => {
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
widgetIPC.handle('bot:status', () => withInvite(bot ? bot.status() : botStatus));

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
widgetIPC.handle('zacks:get', (_e, sym, epsOnly) => zacksStats(sym,epsOnly).catch(() => null));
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
widgetIPC.handle('info:get', async (_e, syms) => {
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
widgetIPC.handle('earnings:get', async () => {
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
  if(!license?.valid())return;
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
widgetIPC.handle('discord:link', async (_e, code) => {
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
widgetIPC.on('log:error', (_e, msg) => { recentErrors.push(new Date().toISOString().slice(11, 19) + ' screen: ' + String(msg).slice(0, 300)); if (recentErrors.length > 30) recentErrors.shift(); });
// "Report a problem": opens a help ticket in Discord through the same link, with the version, device and recent errors
widgetIPC.handle('discord:report', async (_e, text) => {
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
widgetIPC.handle('discord:unlink', () => { delete data.discordLink; save(); return publicData(); });


// ---------- store ----------
function publicData() {
  const { alpacaSecretEnc, alpacaSecretPlain, botTokenEnc, xBearerEnc, discordLink, botState, ...pub } = data;
  pub.displayName = typeof APP_NAME === 'string' ? APP_NAME : 'Midnight Market';
  pub.botHasToken = !!botTokenEnc;
  pub.botHasX = !!xBearerEnc;
  pub.discordLinked = !!discordLink;
  return pub;
}
widgetIPC.handle('store:get', () => {
  const store={...publicData(),showSetup};
  showSetup=false;
  return store;
});
widgetIPC.handle('store:set', (_e, patch) => {
  const { alpacaSecretEnc, alpacaSecretPlain, alpacaKeyId, hasAlpaca, botTokenEnc, xBearerEnc, discordLink, botState,
          botEnabled, botHasToken, botHasX, discordLinked, ...safe } = patch || {};  // secrets only via their own handlers
  const snapshots = Array.isArray(safe.positionsSnapshot) ? safe.positionsSnapshot : [];
  delete safe.positionsSnapshot;
  delete safe.holdingsAsOf;
  delete safe.activitySince;
  const prevAccounts = data.accounts || {};
  if (safe.accounts) {
    safe.accounts = { ...prevAccounts, ...safe.accounts };
    const sizes = rows => JSON.stringify((rows||[]).map(h=>[h.symbol,+h.shares]).sort((a,b)=>a[0].localeCompare(b[0])));
    const through = {...data.holdingsAsOf}, since = {...data.activitySince};
    for (const a of ACCOUNTS) {
      const snapshot = snapshots.includes(a);
      if (!snapshot && rolledFrom[a] === JSON.stringify(safe.accounts[a])) safe.accounts[a]=prevAccounts[a];
      if (snapshot || sizes(safe.accounts[a])!==sizes(prevAccounts[a])) {
        through[a]=todayET();
        delete since[a];
      }
      delete rolledFrom[a];
    }
    safe.holdingsAsOf = through;
    safe.activitySince = since;
  }
  const accountsChanged = safe.accounts && JSON.stringify(safe.accounts) !== JSON.stringify(prevAccounts);
  data = { ...data, ...safe };
  if (accountsChanged) {
    syncDiscord(false).catch(() => {}); if (bot) bot.syncOwner();
  }
  if ('discordShareReturns' in safe) syncDiscord(true).catch(() => {});
  applySettings();
  save();
  rebuildTrayMenu();
  return publicData();
});

// ---------- window ----------
widgetIPC.on('win:setBounds', (_e, b) => {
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
widgetIPC.handle('win:getBounds', () => win ? win.getBounds() : null);
widgetIPC.on('win:menu', () => { if (win) buildContextMenu().popup({ window: win }); });
widgetIPC.on('win:hide', () => win && win.hide());
widgetIPC.on('app:quit', () => app.quit());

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

function send(channel, payload) { if (win && license?.valid()) win.webContents.send(channel, payload); }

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
    { label: process.platform==='darwin'?'Open at login':'Start with Windows', type: 'checkbox', checked: !!data.launchAtLogin,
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
      preload: path.join(__dirname,'src/account-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: false,
      backgroundThrottling: false
    }
  });

  // links (like the Discord invite) open in the normal web browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) require('electron').shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate',e=>e.preventDefault());
  win.loadFile(path.join(__dirname,'src','account.html'));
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
widgetIPC.on('ui:editing', (_e, v) => { editing = !!v; });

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
  try { const m = JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8')); return 'v' + (m.name || m.version || 0); }
  catch { return 'v0'; }
}
function localVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8')).version || 0; }
  catch { return 0; }
}

let updating = false, selfUpdating = false;
// quit and start the new version; the new copy waits for this one to finish closing (see the single-instance check)
function restartApp() {
  if(win && data)saveNow();
  const args = process.argv.slice(1).filter(a => a !== '--after-update');
  try{app.relaunch({ args: [...args, '--after-update'] })}finally{app.exit(0)}
}
async function checkForUpdates(manual) {
  if (!app.isPackaged) {
    if (manual) send('ui:toast', 'Updates are disabled when running from source.');
    return null;
  }
  if (updating || selfUpdating || license?.busy()) return 'busy';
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
    if(!Number.isSafeInteger(manifest?.version))throw Error('Invalid manifest');
    const cur = localVersion();
    if (!(manifest.version > cur)) { if (manual) send('ui:toast', `Up to date (${localVersionName()})`); return false; }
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
    if(editing || accountHost() || license.busy()){
      if(manual)send('ui:toast','Close Settings and finish sync before updating.');
      return 'busy';
    }
    const needsRestart = manifest.files.some(f => /^(main\.js|preload\.js|src\/bot\.js|src\/ws-lite\.js)$/.test(f.path) && oldHashes[f.path] !== f.sha256);
    selfUpdating = true;
    for (const s of staged) {
      fs.mkdirSync(path.dirname(s.dest), { recursive: true });
      fs.writeFileSync(s.dest + '.new', s.buf);
      fs.renameSync(s.dest + '.new', s.dest);
    }
    fs.writeFileSync(path.join(__dirname, 'manifest.json'), JSON.stringify(manifest, null, 2));
    if(win && data){data.updatedTo = 'v'+(manifest.name || manifest.version);saveNow()}          // the reopened widget shows "Updated to vN"
    setTimeout(() => {
      if (!win || needsRestart) restartApp();
      else if (win) { win.webContents.reloadIgnoringCache(); setTimeout(() => { selfUpdating = false; }, 3000); }
    }, 400);
    return true;
  } catch (e) {
    selfUpdating=false;
    console.error('update check failed', e);
    if (manual) send('ui:toast', 'Update check failed: ' + e.message);
    return null;
  } finally { updating = false; }
}
widgetIPC.handle('app:version', () => localVersionName());
// small saved caches (like the portfolio chart's live samples) so they survive restarts
const kvPath = (k) => /^[a-z0-9-]{1,40}$/.test(String(k)) ? path.join(app.getPath('userData'), 'cache-' + k + '.json') : null;
widgetIPC.handle('kv:get', (_e, k) => { const p = kvPath(k); if (!p) return null; try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } });
widgetIPC.handle('kv:set', (_e, k, v) => { const p = kvPath(k); if (!p) return false; try { fs.writeFileSync(p, JSON.stringify(v)); return true; } catch { return false; } });
widgetIPC.on('app:checkUpdates', () => checkForUpdates(true));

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
  const focus=()=>{
    if(license?.valid()&&win&&!win.isDestroyed()){win.show();win.focus()}
    else license?.focus();
  };
  app.on('second-instance',focus);
  app.on('activate',focus);
  app.on('window-all-closed',e=>e?.preventDefault?.());
  app.whenReady().then(()=>{
    if(process.platform==='win32')app.setAppUserModelId('com.stockwidget.app');
    // Keep the updater alive even if sign-in is unavailable.
    setTimeout(()=>checkForUpdates(false),15000);
    setInterval(()=>checkForUpdates(false),UPDATE_EVERY_MS);
    return license.start(accountHost.start);
  }).catch(()=>app.quit());

  function readPortfolio(){
    if(!data)data=load();
    return data;
  }
  function openLicensedWidget(initiating,state){
    if(!license.valid()||!readPortfolio()){app.quit();return}
    if(process.platform==='darwin'&&app.dock)app.dock.hide();
    showSetup=initiating&&['create','unlock','review'].includes(state.stage);
    createWindow();
    createTray();
    watchForUpdates();
    watchDownloads();
    accountHost.beginSync();
    setTimeout(startBot,3000);
    setTimeout(()=>syncDiscord(false).catch(()=>{}),8000);
    setInterval(()=>syncDiscord(false).catch(()=>{}),30*60*1000);
  }
  function stopLicensedWidget(){
    // Relaunch terminates native watchers and all renderer capabilities.
    try{win?.hide();tray?.destroy()}finally{restartApp()}
  }
  (()=>{
    const crypto=require("node:crypto").webcrypto;
    const {TextEncoder,TextDecoder}=require("node:util");
    const {atob,btoa}=require("node:buffer");
'use strict';
function makeRpc(config,request) {
  if(!/^https:\/\/[a-z0-9]{16,32}\.supabase\.co$/.test(config?.url) ||
     !/^sb_publishable_[a-zA-Z0-9_-]{12,256}$/.test(config?.publishable))throw Error('configuration');
  // Bind this transport to the validated values for its entire lifetime.
  const endpoint=config.url+'/rest/v1/rpc/mm_portal',publishable=config.publishable;
  return async function rpc(args){
    const controller=typeof AbortController==='function'?new AbortController():null;
    let timer;
    // Native file-host bridges may ignore AbortSignal. Keep the portal usable
    // even when the native request, or the response body, never completes.
    const deadline=new Promise((_,reject)=>{
      timer=setTimeout(()=>{controller?.abort();reject(Error('offline'))},12000);
    });
    try {
      let response;
      try {
        response=await Promise.race([deadline,request(endpoint,{
          method:'POST',redirect:'error',credentials:'omit',cache:'no-store',
          headers:{'Content-Type':'application/json',apikey:publishable},
          body:JSON.stringify({args}),signal:controller?.signal
        })]);
      }catch{throw Error('offline')}
      if(!response?.ok||response.redirected)throw Error(response?.status===413?'too_large':'unavailable');
      let data;
      try{data=await Promise.race([deadline,response.json()])}
      catch{throw Error('unavailable')}
      if(!data||typeof data!=='object'||Array.isArray(data))throw Error('unavailable');
      return data;
    }finally{clearTimeout(timer)}
  };
}


'use strict';
// This module runs on the user's device. No broker numbers, tokens, news,
// local paths, cache entries, raw Fidelity files or live quotes are exported.
const Vault=(()=>{
  const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
  const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
  const random=()=>hex(crypto.getRandomValues(new Uint8Array(32)));
  const unhex=x=>Uint8Array.from(x.match(/../g),p=>parseInt(p,16));
  const backupKey=()=> 'MM-R-'+random().toUpperCase();
  const encode=bytes=>{
    let s='';for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));
    return btoa(s);
  };
  const decode=s=>Uint8Array.from(atob(s),x=>x.charCodeAt(0));
  function recoveryBytes(raw){
    if(!/^MM-R-[0-9a-f]{64}$/i.test(raw))throw Error('wrong_key');
    return unhex(raw.slice(5));
  }
  async function key(raw){
    return crypto.subtle.importKey('raw',recoveryBytes(raw),'AES-GCM',false,['encrypt','decrypt']);
  }
  // Authenticate writes separately from the device token. The service pins a
  // digest of this account-specific value, never the recovery key itself.
  async function writeProof(raw,uid){
    const hmac=await crypto.subtle.importKey('raw',recoveryBytes(raw),{name:'HMAC',hash:'SHA-256'},false,['sign']);
    const proof=await crypto.subtle.sign('HMAC',hmac,encoder.encode('midnight-market/v1/write/'+uid));
    return hex(new Uint8Array(proof));
  }
  const params=(iv,uid,rev)=>({name:'AES-GCM',iv,additionalData:encoder.encode('midnight-v1/'+uid+'/'+rev)});
  async function seal(data,raw,uid,rev){
    const iv=crypto.getRandomValues(new Uint8Array(12));
    // Enforce the same allowlist even if a host accidentally passes its raw store.
    const bytes=encoder.encode(JSON.stringify(snapshot(data)));
    if(bytes.length>1572800)throw Error('too_large');
    const ct=await crypto.subtle.encrypt(params(iv,uid,rev),await key(raw),bytes);
    return 'v1.'+hex(iv)+'.'+encode(new Uint8Array(ct));
  }
  async function open(sealed,raw,uid,rev){
    if(typeof sealed!=='string'||sealed.length>2097152||!/^v1\.[a-f0-9]{24}\.[a-zA-Z0-9+/]+=*$/.test(sealed))throw Error('damaged');
    const [,iv,payload]=sealed.split('.');
    let bytes;
    try{bytes=await crypto.subtle.decrypt(params(unhex(iv),uid,rev),await key(raw),decode(payload));}
    catch{throw Error('wrong_key')}
    let decoded;
    try{decoded=JSON.parse(decoder.decode(bytes))}catch{throw Error('damaged')}
    if(decoded?.schema!==1)throw Error('upgrade');
    return snapshot(decoded);
  }
  function check(ok){if(!ok)throw Error('invalid_data')}
  const sym=s=>{check(typeof s==='string'&&/^[A-Z0-9^][A-Z0-9.\-^=]{0,19}$/.test(s));return s};
  const num=n=>{check(typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<1e16);return n};
  const opt=n=>n==null?null:num(n);
  const day=d=>{
    check(typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d));
    const t=Date.parse(d+'T00:00:00Z');
    check(Number.isFinite(t)&&new Date(t).toISOString().slice(0,10)===d);
    return d;
  };
  const acct=a=>{check(['individual','roth'].includes(a));return a};
  const arr=(list,fn)=>{check(Array.isArray(list)&&list.length<=60000);return list.map(fn)};
  const flag=x=>{check(typeof x==='boolean');return x};
  function project(source) {
    const result={schema:1,accounts:{},holdingsAsOf:{}};
    for(const name of ['individual','roth']){
      result.accounts[name]=arr(source.accounts?.[name],h=>{
        check(h?.shares>0&&(h.cost==null||h.cost>=0));return {symbol:sym(h.symbol),shares:num(h.shares),cost:opt(h.cost)};
      });
      if(source.holdingsAsOf?.[name])result.holdingsAsOf[name]=day(source.holdingsAsOf[name]);
    }
    result.watchlist=[...new Set(arr(source.watchlist??[],sym))];
    result.trades=arr(source.trades??[],t=>({a:acct(t.a),sym:sym(t.sym),d:day(t.d),qty:num(t.qty),
      price:opt(t.price),amt:opt(t.amt),act:/reinvest/i.test(t.act)?'Reinvestment':t.qty<0?'Sold':'Bought'}));
    result.dividends=arr(source.dividends??[],t=>({a:acct(t.a),sym:sym(t.sym),d:day(t.d),amt:num(t.amt),
      kind:/capital gain/i.test(t.kind)?'Capital gain':/reinvest/i.test(t.kind)?'Reinvestment':'Payout'}));
    result.history=arr(source.history??[],t=>({d:day(t.d),t:num(t.t),i:opt(t.i),r:opt(t.r)}));
    result.alerts=arr(source.alerts??[],a=>{
      check(['move','above','below'].includes(a.type)&&typeof a.id==='string'&&/^[a-z0-9_-]{1,64}$/i.test(a.id)&&a.value>0);
      return {id:String(a.id),type:a.type,value:num(a.value),symbol:sym(a.symbol),active:flag(a.active),
        firedDay:a.firedDay?day(a.firedDay):null,firedAt:opt(a.firedAt)};
    });
    result.portfolioName=typeof source.portfolioName==='string'?source.portfolioName.replace(/[<>\u0000-\u001F]/g,'').slice(0,40):'';
    result.theme=source.theme==='oled'?'oled':'default';
    // Materialize the renderer defaults. Just opening Settings must not create
    // another revision or carry a previous user's display flags into a restore.
    result.look={accent:'violet',gain:'classic',text:'m',density:'comfy'};
    for(const k of ['art','dayLine','statDay','statLife','statExt','flash','tabInsights','tabAlloc','tabHist','tabNight','logos','names'])
      result.look[k]=flag(source.look?.[k]??true);
    const choices={accent:['violet','blue','mint','gold','rose'],gain:['classic','cb'],text:['s','m','l'],density:['comfy','dense']};
    for(const [k,allowed] of Object.entries(choices)){
      const v=source.look?.[k];if(allowed.includes(v))result.look[k]=v;
    }
    for(const k of ['show52','showValues','showPChart','showBench','showMarkers','showExt','showSpark'])
      result[k]=flag(source[k]??true);
    return result;
  }
  // The widget writes an intraday estimate every couple of minutes. Never
  // treat two different live ticks as competing edits or save them as backups.
  const exchangeDay=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',
    year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  function snapshot(data){
    const result=project(data),day=exchangeDay();
    result.history=result.history.filter(row=>row.d<day);
    return result;
  }
  const digest=async d=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify(d)))));
  // Restore only the explicit allowlist. Preserve local importer identifiers for
  // identical entries on this machine. Never transfer an account number.
  function apply(local,snapshot,switching=false) {
    const dto=project(snapshot),today=exchangeDay();
    dto.history=dto.history.filter(row=>row.d<today);
    if(switching){
      // Keep machine credentials and window preferences on the host. Prevent
      // automatic Discord sharing or file imports from crossing the switch.
      const next={...local,...dto,localCacheScope:random().slice(0,12),autoImport:false,
        discordShare:false,discordShareReturns:false,activeAccount:'individual',view:'list'};
      delete next.schema;
      for(const k of ['holdings','lastAutoImport','infoCache','zacksCache','labCopied'])delete next[k];
      return next;
    }
    const priorData=project(local);
    if(JSON.stringify(priorData.accounts)===JSON.stringify(dto.accounts)){
      const live=priorData.history.find(row=>row.d===today);
      if(live)dto.history.push(live);
    }
    for(const key of ['trades','dividends']){
      const old=local[key]||[];
      const index=new Map();
      const prior=priorData[key];
      prior.forEach((t,i)=>{if(old[i].n)index.set(JSON.stringify(t),old[i].n)});
      for(const t of dto[key]){
        const n=index.get(JSON.stringify(t));if(n)t.n=n;
      }
    }
    delete dto.schema;
    return {...local,...dto};
  }
  function describe(p){
    return {individual:p.accounts.individual.length,roth:p.accounts.roth.length,
      watchlist:p.watchlist.length,trades:p.trades.length,alerts:p.alerts.length,name:p.portfolioName};
  }
  return {random,backupKey,seal,open,project,snapshot,apply,digest,describe,exchangeDay,writeProof};
})();


'use strict';
// The host provides access to local settings, atomic portfolio replacement,
// OS-protected session storage and the HTTPS RPC. No tokens reach the UI.
function accountEngine({rpc,platform,device,owner,read,replace,storeSession,discord,isEditing=()=>false,now=Date.now,licensedOnly=false,onDenied=()=>{}},V) {
  let enrollment=null;
  let session=device||null, staging=null, busy=false, lastError='', proposed=null;
  const uidOK=u=>typeof u==='string'&&/^\d{15,22}$/.test(u);
  const markerOK=o=>uidOK(o?.uid)&&/^[a-f0-9]{64}$/.test(o.hash);
  // Session secrets are removed on logout. Retain only the local owner's
  // identifier and last synchronized hash in the protected device envelope.
  if(!owner&&session?.hash)owner={uid:session.uid,hash:session.hash};
  if(owner&&(!markerOK(owner)||(owner.pending&&!markerOK(owner.pending))))throw Error('locked');
  const different=()=>!!(session&&owner&&session.uid!==owner.uid);
  const save=async (value,marker=owner)=>{
    await storeSession(value,marker);
    session=value;owner=marker;
  };
  const requireSession=()=>{if(!session)throw Error('signed_out')};
  const local=()=>V.snapshot(read());
  const localHash=()=>V.digest(local());
  const scope=()=>read().localCacheScope||null;
  const empty=()=>V.snapshot({accounts:{individual:[],roth:[]}});
  const hasData=snap=>!!(snap.accounts.individual.length||snap.accounts.roth.length||
    snap.watchlist.length||snap.trades.length||snap.dividends.length||snap.history.length||snap.alerts.length);
  const emptyRestore=()=>!!(session?.needsSetup&&proposed&&hasData(proposed.data)&&!hasData(local()));
  async function checkOwner(){
    if(different()&&await localHash()!==owner.hash)throw Error('unsynced_owner');
  }
  // Recovery after a power loss between local replacement and session storage.
  // No uncertain copy may be sent to either user.
  async function settleSwitch(){
    if(!owner?.pending)return;
    const {pending,...previous}=owner;
    const next={uid:pending.uid,hash:pending.hash};
    // An atomic owner switch also rotates the device-local cache namespace.
    // It still tells us which owner is active if the user edited after the
    // failed session write and neither original snapshot hash matches.
    let marker;
    if(Object.hasOwn(pending,'beforeScope')){
      const current=scope();
      if(current===pending.beforeScope)marker=previous;
      else if(/^[a-f0-9]{12}$/.test(current))marker=next;
    }else{
      const h=await localHash();
      marker=h===pending.hash?next:h===previous.hash?previous:null;
    }
    if(!marker)throw Error('unsynced_owner');
    await save(session,marker);
  }
  const ask=async fields=>{
    const result=await rpc(fields);
    if(result?.error)throw Error(result.error);
    if(!result||typeof result!=='object'||Array.isArray(result))throw Error('unavailable');
    return result;
  };
  async function query(op,params={}){
    requireSession();
    let result;
    try{result=await ask({op,token:session.token,...params})}
    catch(e){
      if(e.message==='denied'&&op!=='logout'){
        try{await save(null)}finally{proposed=null;staging=null;onDenied()}
      }
      throw e;
    }
    if(result.uid!==undefined&&result.uid!==session.uid)throw Error('wrong_account');
    if(['status','save','read'].includes(op)){
      if(result.uid!==session.uid||result.device&&result.device!==session.device)throw Error('wrong_account');
      if(!Number.isSafeInteger(result.rev)||result.rev<0)throw Error('unavailable');
    }
    return result;
  }
  function state(){
    if(!session)return {stage:'signed_out',error:lastError,platform,discord:!!discord};
    const {rev,uid,expires,sessionEnds,lastSync,paused,needsSetup}=session;
    return {stage:proposed?'review':needsSetup?(rev?'unlock':'create'):paused?'paused':'connected',
      platform,uid,rev,expires,sessionEnds,lastSync,error:lastError,differentAccount:different(),
      discord:!!discord,canReview:!!(needsSetup&&session.key),emptyRestore:emptyRestore(),
      review:proposed?{local:V.describe(different()?empty():local()),cloud:V.describe(proposed.data),rev:proposed.rev,
        saved:proposed.saved,old:proposed.old,conflict:proposed.conflict}:null};
  }
  const strip=v=>String(v||'').trim().toUpperCase();
  async function signin(p,expectedUid){
    if(session)throw Error('already_signed_in');
    const code=strip(p.code),key=strip(p.key);
    if(!/^MM-D-[A-F0-9]{32}$/.test(code))throw Error('bad_code');
    if(key&&!/^MM-L-[A-F0-9]{32}$/.test(key))throw Error('license_required');
    const token=V.random();
    const r=await ask({op:'redeem',label:platform,code,key,token});
    if((expectedUid&&r.uid!==expectedUid)||(licensedOnly&&owner&&owner.uid!==r.uid)){
      await ask({op:'logout',token}).catch(()=>{});throw Error('wrong_account');
    }
    if(!uidOK(r.uid)||!Number.isSafeInteger(r.rev)||r.rev<0)throw Error('unavailable');
    const {uid,rev,device,expires,sessionEnds}=r;
    try{await save({uid,rev,device,expires,sessionEnds,token,needsSetup:true,paused:true})}
    catch(e){await ask({op:'logout',token}).catch(()=>{});throw e}
    staging=null;proposed=null;
  }
  async function discordLogin(p){
    if(session||!discord)throw Error('denied');
    const key=strip(p.key);
    if(key&&!/^MM-L-[A-F0-9]{32}$/.test(key))throw Error('license_required');
    const result=await discord.authorize('login',!!key);
    if(!uidOK(result.uid))throw Error('discord_failed');
    if(licensedOnly&&owner&&owner.uid!==result.uid)throw Error('wrong_account');
    await signin({code:result.code,key},result.uid);
    if(!session.rev||!result.unlock)return;
    await checkOwner();
    const recovery=discord.unwrap(session.uid,result.unlock);
    // Authenticate an existing backup before retaining the key. Stay paused
    // until the user has reviewed and explicitly selected a portfolio.
    await review(recovery);
    try{await save({...session,key:recovery})}
    catch(e){proposed=null;throw e}
  }
  async function manageDiscord(){
    enrollment=null;
    if(!discord||!session.key||session.needsSetup||different()||proposed)throw Error('key_first');
    await query('status');
    const entry=await discord.authorize('manage');
    if(entry.uid!==session.uid||typeof entry.enabled!=='boolean')throw Error('wrong_account');
    await query('status');
    enrollment=entry;
    return {...state(),unlockEnabled:entry.enabled};
  }
  async function changeDiscord(p){
    const entry=enrollment;
    enrollment=null;
    if(!entry||entry.uid!==session.uid||!session.key||different()||session.needsSetup||
       p.confirmed!==true||typeof p.enabled!=='boolean')throw Error('discord_expired');
    if(p.enabled)await incoming(session.key);
    else await query('status');
    await discord.finish(entry,p.enabled,session.key);
    return {...state(),unlockChanged:p.enabled};
  }
  async function remember(rev,key,hash){
    await save({...session,rev,key,hash,needsSetup:false,paused:false,lastSync:now()},{uid:session.uid,hash});
    proposed=null;staging=null;
  }
  async function upload(snapshot,base,key,rememberNow=true,expected=null){
    if(different()&&rememberNow)throw Error('wrong_account');
    const [sealed,proof,hash]=await Promise.all([
      V.seal(snapshot,key,session.uid,base+1),V.writeProof(key,session.uid),V.digest(snapshot)
    ]);
    if(await localHash()!==(expected||hash))throw Error('review_again');
    const out=await query('save',{base,sealed,proof});
    if(out.rev!==base+1)throw Error('conflict');
    if(rememberNow)await remember(out.rev,key,hash);
    return out.rev;
  }
  async function incoming(key,rev){
    const r=await query('read',rev?{rev}:{});
    if(!r.rev||!r.sealed||rev&&r.rev!==rev)throw Error('gone');
    const decoded=await V.open(r.sealed,key,session.uid,r.rev);
    return {data:decoded,rev:r.rev,key,saved:r.saved,old:!!rev};
  }
  async function review(key,rev,conflict=false){
    const remote=await incoming(key,rev);
    if(!rev && remote.rev<session.rev)throw Error('conflict');
    proposed={...remote,conflict,localHash:await localHash()};
  }
  async function install(copy,before,rev,key,manual){
    const hash=await V.digest(copy);
    const prior=different()?owner.uid:null;
    if(prior){
      await checkOwner();
      await save({...session,paused:true},{...owner,pending:{uid:session.uid,hash,beforeScope:scope()}});
    }
    await replace(copy,before,manual,prior,session.uid);
    await remember(rev,key,hash);
  }
  async function startFresh(){
    await checkOwner();
    const before=local(),blank=empty(),priorHash=owner.hash;
    if(await V.digest(before)!==priorHash)throw Error('unsynced_owner');
    const rev=await upload(blank,0,staging,false,priorHash);
    // If the device changed during upload, re-open as an existing account.
    await save({...session,rev});
    await install(blank,before,rev,staging,true);
  }
  async function restore(){
    if(!proposed)throw Error('review_again');
    const chosen=proposed;
    const r=await query('status');
    if(r.rev!==(chosen.old?session.rev:chosen.rev))throw Error('review_again');
    await checkOwner();
    // Hosts compare the exact expected state just before the atomic write.
    const before=local();
    if(await V.digest(before)!==chosen.localHash)throw Error('review_again');
    let head=chosen.rev;
    if(chosen.old){
      // An explicit restore creates a fresh version without rewriting history.
      if(different())throw Error('wrong_account');
      head=await upload(chosen.data,session.rev,chosen.key,false,chosen.localHash);
      // If local storage fails after restoring an earlier server version, pause
      // before attempting any other write. Never publish stale local data.
      await save({...session,paused:true});
    }
    await install(chosen.data,before,head,chosen.key,true);
  }
  async function sync(auto=false){
    if(!session||session.needsSetup||session.paused||proposed||auto&&isEditing())return;
    if(different())throw Error('wrong_account');
    const r=await query('status');
    if(r.rev<session.rev)throw Error('conflict');
    if(auto&&isEditing())return;
    const snap=local(),hash=await V.digest(snap);
    if(r.rev===session.rev){
      if(hash!==session.hash){
        // Missing local files and deliberate deletions both look like empty
        // arrays. Never propagate a wipe without comparing the saved copy.
        const noPositions=x=>!x.accounts.individual.length&&!x.accounts.roth.length;
        if(noPositions(snap)){
          const remote=await incoming(session.key);
          if(remote.rev!==r.rev||await localHash()!==hash)throw Error('review_again');
          if(!noPositions(remote.data)||(!hasData(snap)&&hasData(remote.data))){
            proposed={...remote,conflict:true,localHash:hash};
            return;
          }
        }
        if(auto&&isEditing())return;
        await upload(snap,r.rev,session.key);
      }
      else session.lastSync=now();
      return;
    }
    const remote=await incoming(session.key);
    if(remote.rev<r.rev)throw Error('conflict');
    const cloudHash=await V.digest(remote.data);
    if(hash===cloudHash){await remember(remote.rev,session.key,hash);return}
    const latest=local(),latestHash=await V.digest(latest);
    if(auto&&isEditing())return;
    if(latestHash!==session.hash){
      proposed={...remote,conflict:true,localHash:latestHash};
      return;
    }
    await replace(remote.data,latest,!auto,null,session.uid);
    await remember(remote.rev,session.key,cloudHash);
  }
  async function handle(op,p={}){
    if(op==='state')return state();
    if(busy)throw Error('busy');
    busy=true;
    lastError='';
    try{
      if(op!=='logout')await settleSwitch();
      if(op!=='discord_change'&&op!=='auto'&&op!=='verify_license')enrollment=null;
      if(op==='verify_license'&&licensedOnly){
        requireSession();
        if(different())throw Error('wrong_account');
        const r=await query('status');
        const end=Date.parse(r.sessionEnds),expires=r.expires===null?Infinity:Date.parse(r.expires);
        if(!uidOK(r.uid)||typeof r.device!=='string'||r.device!==session.device||
           !/^[a-f0-9-]{36}$/.test(r.device)||typeof r.sessionEnds!=='string'||
           !(r.expires===null||typeof r.expires==='string')||!(Math.min(end,expires)>now()))throw Error('denied');
        // Bind even an unsynced profile to its first verified identity.
        if(!owner)await save(session,{uid:r.uid,hash:await V.digest(empty())});
        return {uid:r.uid,until:Math.min(end,expires)};
      }
      if(op==='signin')await signin(p);
      else if(op==='discord_login')await discordLogin(p);
      else if(op==='logout'){
        if(session)await query('logout').catch(()=>{});
        await save(null);proposed=null;staging=null;
      }else{
        requireSession();
        if(op==='discord_manage')return await manageDiscord();
        if(op==='discord_change')return await changeDiscord(p);
        if(op==='make_key'){
          if(!session.needsSetup||session.rev)throw Error('denied');
          await checkOwner();
          staging ||= V.backupKey();
          return {...state(),recovery:staging};
        }
        if(op==='start'){
          if(!staging||!session.needsSetup||session.rev||!p.saved)throw Error('key_first');
          if(different()&&p.empty!==true)throw Error('wrong_account');
          try{
            if(different())await startFresh();
            else await upload(local(),0,staging);
          }
          catch(e){
            if(e.message==='conflict'){const current=await query('status');await save({...session,rev:current.rev});staging=null}
            throw e;
          }
        }else if(op==='unlock'){
          if(!session.needsSetup||!session.rev)throw Error('denied');
          await checkOwner();
          await review(strip(p.key));
        }else if(op==='pull')await restore();
        else if(op==='push'){
          if(different())throw Error('wrong_account');
          if(emptyRestore())throw Error('empty_restore');
          const chosen=local();
          if(!proposed||proposed.old||await V.digest(chosen)!==proposed.localHash)throw Error('review_again');
          await upload(chosen,proposed.rev,proposed.key);
        }else if(op==='cancel'){
          if(!session.needsSetup)await save({...session,paused:true});
          proposed=null;
        }else if(op==='sync'||op==='auto')await sync(op==='auto');
        else if(op==='pause'){await save({...session,paused:true});proposed=null}
        else if(op==='resume'){
          if(session.needsSetup)throw Error('key_first');
          await save({...session,paused:false});await sync();
        }else if(op==='devices')return {...state(),devices:(await query('devices')).devices};
        else if(op==='disconnect'){
          if(!/^[0-9a-f-]{36}$/i.test(p.device))throw Error('invalid');
          await query('disconnect',{device:p.device});
          return {...state(),devices:(await query('devices')).devices};
        }else if(op==='versions')return {...state(),versions:(await query('versions')).versions};
        else if(op==='version'){
          if(!session.key||!Number.isSafeInteger(p.rev)||p.rev<1)throw Error('invalid');
          await review(session.key,p.rev);
        }else if(op==='review'){
          if(!session.key)throw Error('key_first');
          await checkOwner();
          await review(session.key,undefined,!session.needsSetup);
        }else if(op==='recovery'){
          if(!session.key)throw Error('key_first');
          await query('status');return {...state(),recovery:session.key};
        }else throw Error('invalid');
      }
      return state();
    }catch(e){
      if(['review_again','conflict','gone'].includes(e.message))proposed=null;
      lastError=e.message;throw e;
    }finally{busy=false}
  }
  return {handle,state,canAuto:()=>!busy&&!!session&&!different()&&!owner?.pending&&!session.paused&&!session.needsSetup&&!proposed&&!isEditing()};
}


'use strict';
// Compiled into the desktop main process. Keep tokens and recovery keys out of widget-data.json.
function registerMidnightAccount({config,require,app,safeStorage,ipcMain,read,commit,isEditing,isWidget,notify,Engine,V,makeRpc,discord,license}){
  const path=require('node:path'),fs=require('node:fs');
  const file=n=>path.join(app.getPath('userData'),n);
  const loginFile=file('sync-session.bin');
  const atomic=(target,bytes)=>{
    const temp=target+'.'+require('node:crypto').randomUUID()+'.tmp';
    try{
      fs.writeFileSync(temp,bytes,{mode:0o600,flag:'wx',flush:true});
      fs.renameSync(temp,target);
    }catch{
      try{fs.unlinkSync(temp)}catch{}
      throw Error('locked');
    }
  };
  let controller,problem='unconfigured',inFlight=0;
  const platform=process.platform==='darwin'?'Mac':'Windows';
  const status=()=>controller?.state()||{stage:'unconfigured',error:problem,platform};
  function start(){
    if(controller)return controller;
    if(!config)return;
    try {
      problem='configuration';
      const rpc=makeRpc(config,fetch);
      problem='locked';
      if(!safeStorage.isEncryptionAvailable()||
         (process.platform==='linux'&&safeStorage.getSelectedStorageBackend?.()==='basic_text'))return;
      const load=()=>JSON.parse(safeStorage.decryptString(fs.readFileSync(loginFile)));
      const stored=fs.existsSync(loginFile)?load():null;
      if(stored&&stored.origin!==config.url)return;
      const storeSession=async(session,owner)=>{
        if(!session&&!owner){if(fs.existsSync(loginFile))fs.unlinkSync(loginFile);return}
        atomic(loginFile,safeStorage.encryptString(JSON.stringify({origin:config.url,session,owner})));
      };
      controller=Engine({rpc,platform,read,isEditing,discord,device:stored?.session,owner:stored?.owner,storeSession,
        licensedOnly:!!license,onDenied:()=>license?.relock(),
        replace:async(snapshot,before,manual,previousOwner,incomingUid)=>{
          if(license&&!license.valid())throw Error('denied');
          if((!manual&&isEditing())||JSON.stringify(V.snapshot(read()))!==JSON.stringify(before))throw Error('review_again');
          if(previousOwner&&(!manual||!/^\d{15,22}$/.test(previousOwner)))throw Error('wrong_account');
          const backup=file(previousOwner?'before-switch-'+previousOwner+'.bin':'before-sync.bin');
          const prior={...before};
          if(previousOwner){
            const current=read();
            // Save device-specific flags only in this encrypted local backup.
            // They are intentionally absent from portfolio sync payloads.
            for(const k of ['autoImport','lastAutoImport','discordShare','discordShareReturns','localCacheScope'])
              if(current[k]!==undefined)prior[k]=current[k];
          }
          atomic(backup,safeStorage.encryptString(JSON.stringify(prior)));
          const next=V.apply(read(),snapshot,!!previousOwner);
          // A legacy news webhook is independent of account authentication.
          // Never send newly restored data to a different news recipient.
          if(next.discordLink&&next.discordLink.u!==incomingUid){
            delete next.discordLink;
            next.discordShare=false;
            next.discordShareReturns=false;
          }
          commit(next,manual);
        }},V);
    }catch{controller=null}
    return controller;
  }
  function beginSync(){
    const tick=async()=>{
      if((license&&!license.valid())||!controller?.canAuto())return;
      inFlight++;
      try{
        const s=await controller.handle('auto');
        if(s.stage==='review')notify('Two devices changed. Choose a copy in Account & sync.');
      }catch(e){
        if(e.message==='denied'){
          if(license)license.relock();
          else notify('Your sync session ended. This device still has its local portfolio.');
        }
      }
      finally{inFlight--}
    };
    setTimeout(tick,9000);setInterval(tick,60000);
  }
  // The licensed host owns startup and starts sync only after online verification.
  if(!license)app.whenReady().then(()=>{start();beginSync()});
  ipcMain.handle('mm:account',async(event,op,args={})=>{
    if(!isWidget(event)||license&&(!license.valid()||op==='discord_login'||op==='signin'))return {error:'denied'};
    if(op==='discord_cancel'){discord?.cancel();return status()}
    if(typeof op!=='string'||!['discord_login','discord_manage','discord_change','state','signin','logout','make_key','start','unlock','pull','push','cancel',
      'sync','pause','resume','devices','disconnect','versions','version','review','recovery'].includes(op))return {error:'denied'};
    if(!license&&!controller&&problem==='locked')start();
    if(!controller)return status();
    inFlight++;
    try{
      const result=await controller.handle(op,args);
      if(license&&(op==='logout'||result.stage==='signed_out'))license.relock();
      return license&&!license.valid()?{error:'denied'}:result;
    }
    catch(e){
      if(license&&e.message==='denied')license.relock();
      return license&&!license.valid()?{error:'denied'}:{...status(),error:/^[a-z_]+$/.test(e.message)?e.message:'unavailable'};
    }
    finally{inFlight--}
  });
  return Object.assign(()=>inFlight>0,{start,beginSync});
}


'use strict';
// Main process only. The browser gets a state nonce and S256 challenge, never
// a device token, recovery key, license, verifier or enrollment capability.
function discordDesktop({request,openExternal,require,timeout=180000}){
  const http=require('node:http'),C=require('node:crypto');
  const {URL,URLSearchParams}=require('node:url');
  const endpoint='https://stock-widget-production.up.railway.app/desktop/discord';
  const redirect=new URL('http://127.0.0.1:48672/discord/callback');
  let cancel;
  async function post(payload){
    try{
      const response=await request(endpoint,{method:'POST',redirect:'error',credentials:'omit',cache:'no-store',
        headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(24000)});
      if(!response.ok||response.redirected)throw Error('discord_failed');
      const result=await response.json();
      if(result?.error)throw Error(result.error);
      if(!result||typeof result!=='object')throw Error('discord_failed');
      return result;
    }catch(e){
      if(['discord_failed','no_license','license_required','discord_expired'].includes(e.message))throw e;
      throw Error('discord_unavailable');
    }
  }
  function authorize(op,activating=false){
    return new Promise((resolve,reject)=>{
      if(cancel)return reject(Error('busy'));
      const state=C.randomBytes(32).toString('hex'),verifier=C.randomBytes(32).toString('hex');
      const challenge=C.createHash('sha256').update(verifier).digest('base64url');
      let done=false,timer;
      const server=http.createServer({maxHeaderSize:8192,headersTimeout:5000},(req,res)=>{
        const reply=(status,msg)=>{
          res.writeHead(status,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store',
            'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",'Referrer-Policy':'no-referrer',Connection:'close'});
          res.end(msg);
        };
        let q;
        try{q=new URL(req.url,redirect)}catch{}
        if(done||req.method!=='GET'||req.headers.host!==redirect.host||q?.origin!==redirect.origin||
           q.pathname!==redirect.pathname||q.searchParams.getAll('state').length!==1||
           q.searchParams.get('state')!==state||q.searchParams.getAll('iss').length>1||
           (q.searchParams.has('iss')&&q.searchParams.get('iss')!=='https://discord.com')){
          return reply(400,'Invalid sign-in request.');
        }
        const code=q.searchParams.get('code');
        if(q.searchParams.has('error')||q.searchParams.getAll('code').length!==1||!code){
          reply(200,'Sign-in canceled. Return to Midnight Market.');
          return stop('discord_cancelled');
        }
        reply(200,'Return to Midnight Market to finish signing in. You can close this tab.');
        stop();
        // The exchange can take a few seconds. Honor Cancel while it runs,
        // too, so the engine never redeems a canceled response.
        const abandon=()=>{cancel=null;reject(Error('discord_cancelled'))};
        cancel=abandon;
        post({op,code,verifier,activating}).then(resolve,reject)
          .finally(()=>{if(cancel===abandon)cancel=null});
      });
      server.maxConnections=8;
      server.setTimeout(5000);
      function stop(error){
        if(done)return;
        done=true;cancel=null;clearTimeout(timer);
        server.close();
        if(error){server.closeAllConnections();reject(Error(error))}
      }
      cancel=()=>stop('discord_cancelled');
      timer=setTimeout(()=>stop('discord_expired'),timeout);
      server.on('error',()=>stop('discord_port'));
      post({op:'config'}).then(({app})=>{
        if(done)return;
        if(typeof app!=='string'||!/^\d{15,22}$/.test(app))return stop('discord_unavailable');
        const params=new URLSearchParams({client_id:app,response_type:'code',scope:'identify',prompt:'consent',
          redirect_uri:redirect.href,state,code_challenge:challenge,code_challenge_method:'S256'});
        server.listen(Number(redirect.port),redirect.hostname,()=>{
          if(done){server.close();return}
          Promise.resolve().then(()=>openExternal('https://discord.com/oauth2/authorize?'+params))
            .catch(()=>stop('discord_unavailable'));
        });
      }).catch(()=>stop('discord_unavailable'));
    });
  }
  function cipher(uid,entry,iv,encrypt){
    if(!/^\d{15,22}$/.test(uid)||!/^([a-f0-9]{64})$/.test(entry.key)||
       !/^[a-f0-9-]{36}$/.test(entry.version))throw Error('discord_failed');
    const create=encrypt?C.createCipheriv:C.createDecipheriv;
    const c=create('aes-256-gcm',Buffer.from(entry.key,'hex'),iv);
    c.setAAD(Buffer.from('midnight/discord-unlock/v1/'+uid+'/'+entry.version));
    return c;
  }
  function unwrap(uid,entry){
    try{
      if(!/^[a-f0-9]{120}$/.test(entry.box))throw Error();
      const bytes=Buffer.from(entry.box,'hex');
      const c=cipher(uid,entry,bytes.subarray(0,12),false);
      c.setAuthTag(bytes.subarray(44));
      return 'MM-R-'+Buffer.concat([c.update(bytes.subarray(12,44)),c.final()]).toString('hex').toUpperCase();
    }catch{throw Error('discord_recovery')}
  }
  async function finish(entry,enabled,recovery){
    const payload={op:'finish',ticket:entry.ticket,enabled};
    if(enabled){
      if(!/^MM-R-[A-F0-9]{64}$/.test(recovery))throw Error('wrong_key');
      const iv=C.randomBytes(12),c=cipher(entry.uid,entry,iv,true);
      payload.box=Buffer.concat([iv,c.update(Buffer.from(recovery.slice(5),'hex')),c.final(),c.getAuthTag()]).toString('hex');
    }
    const result=await post(payload);
    if(result.uid!==entry.uid||result.enabled!==enabled)throw Error('discord_failed');
  }
  return {authorize,unwrap,finish,cancel:()=>cancel?.()};
}


'use strict';
// Kept outside the renderer. Only a fresh status from mm_portal can open the
// real widget. No portfolio, keys or license/session identifiers in gate IPC.
function licenseHost({app,BrowserWindow,ipcMain,screen,require,dir,open,stop,update,discord,now=Date.now}){
  const path=require('node:path');
  const gateFile=path.join(dir,'src','gate.html');
  const gateURL=require('node:url').pathToFileURL(gateFile).href;
  let gate,engine,init,deadline=0,lastCheck=0,renewTimer,expiryTimer;
  let opened=false,ending=false,checking=false,error='',initiating=false;
  const valid=()=>opened&&!ending&&now()<deadline;
  const active=()=>engine?.state()?.stage!=='signed_out'&&!!engine;
  const snapshot=()=>({stage:valid()?'granted':checking?'checking':!engine?'unconfigured':active()?'locked':'signed_out',
    error,hasSession:active()});
  const safeMessage=e=>/^[a-z_]{1,40}$/.test(e?.message)?e.message:'unavailable';
  const focus=()=>{if(gate&&!gate.isDestroyed()){gate.show();gate.focus()}};
  const sender=e=>!!gate&&!gate.isDestroyed()&&e.sender===gate.webContents&&
    e.senderFrame===gate.webContents.mainFrame&&e.senderFrame?.url===gateURL;
  function quit(){
    if(ending||opened)return;
    ending=true;
    discord?.cancel();
    app.quit();
  }
  function show(){
    if(gate||opened||ending)return;
    const area=screen.getPrimaryDisplay().workArea;
    gate=new BrowserWindow({width:Math.min(area.width,410),height:Math.min(area.height,640),frame:false,
      show:false,resizable:false,title:'Midnight Market',backgroundColor:'#080d1c',
      icon:path.join(dir,'assets','icon.png'),webPreferences:{preload:path.join(dir,'src','gate-preload.js'),
        contextIsolation:true,sandbox:true,nodeIntegration:false,devTools:false}});
    gate.setMenu?.(null);
    gate.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    gate.webContents.on('will-navigate',e=>e.preventDefault());
    gate.once('ready-to-show',focus);
    gate.once('closed',()=>{gate=null;quit()});
    gate.loadFile(gateFile);
  }
  function relock(){
    if(ending||!opened)return;
    ending=true;deadline=0;
    clearTimeout(renewTimer);clearTimeout(expiryTimer);
    // Terminate all renderer capabilities, timers and native jobs together.
    stop();
  }
  function schedule(ms){
    clearTimeout(renewTimer);
    renewTimer=setTimeout(()=>verify(),ms);
  }
  async function verify(op='retry',args={}){
    if(ending||checking)return snapshot();
    checking=true;error='';
    try{
      if(!engine)engine=init();
      if(!engine)throw Error('locked');
      if(op==='logout'){await engine.handle('logout');return}
      if(op==='signin'||op==='discord_login'){
        if(active())throw Error('already_signed_in');
        initiating=true;
        await engine.handle(op,{code:args?.code,key:args?.key});
      }
      if(ending)return;
      if(!active()){if(opened)relock();return}
      const r=await engine.handle('verify_license');
      if(ending)return;
      const stamp=now();
      if(!Number.isFinite(r?.until)||r.until<=stamp)throw Error('denied');
      lastCheck=stamp;
      // Bound a transient network interruption on a running, verified session.
      deadline=Math.min(r.until,lastCheck+300000);
      clearTimeout(expiryTimer);
      expiryTimer=setTimeout(relock,deadline-stamp);
      schedule(60000);
      if(!opened){
        opened=true;
        if(gate&&!gate.isDestroyed())gate.destroy();
        open(initiating,engine.state());
      }
    }catch(e){
      error=safeMessage(e);
      if(opened){
        if(['offline','unavailable','busy'].includes(error)&&valid())schedule(error==='busy'?1500:15000);
        else relock();
      }
    }finally{
      checking=false;
      if(!opened&&!ending)show();
    }
  }
  ipcMain.handle('mm:license',async(e,op,args={})=>{
    if(!sender(e)||opened||ending)return {error:'denied'};
    if(op==='state')return snapshot();
    if(op==='quit'){quit();return}
    if(op==='discord_cancel'){discord.cancel();return snapshot()}
    if(checking)return snapshot();
    if(op==='update'){const result=await update();return {...snapshot(),update:result}}
    if(!['signin','discord_login','retry','logout'].includes(op))return {error:'denied'};
    await verify(op,args);
    return snapshot();
  });
  return {
    valid,focus,relock,busy:()=>checking,
    start(factory){
      init=factory;
      const power=require('electron').powerMonitor;
      power?.on('resume',()=>{if(opened){if(!valid())relock();else void verify()}});
      return verify();
    }
  };
}


const discord=discordDesktop({require,request:fetch,openExternal:url=>require('electron').shell.openExternal(url)});
app.on('before-quit',()=>discord.cancel());
license=licenseHost({app,BrowserWindow,ipcMain,screen,require,dir:__dirname,discord,
  open:openLicensedWidget,stop:stopLicensedWidget,update:()=>checkForUpdates(true)});
accountHost=registerMidnightAccount({license,discord,config:{"url": "https://lxgplgqzbvxlfrvazgga.supabase.co", "publishable": "sb_publishable_WZHTojaHHueihQZ0DY9yzA_7O-lr2sA"},require,app,safeStorage,ipcMain,read:()=>{const p=readPortfolio();if(!p)throw Error('locked');return p},Engine:accountEngine,V:Vault,makeRpc,
  isEditing:()=>editing,isWidget,
  notify:msg=>send('ui:toast',msg),
  commit:next=>{
    if(!license.valid())throw Error('denied');
    delete next.activitySince;
    clearTimeout(saveTimer);
    const target=storePath(),tmp=target+'.'+require('node:crypto').randomUUID()+'.tmp';
    try {
      fs.writeFileSync(tmp,JSON.stringify(next),{flag:'wx',mode:0o600,flush:true});
      fs.renameSync(tmp,target);
    }catch{
      try{fs.unlinkSync(tmp)}catch{}
      save();throw Error('locked');
    }
    data=next;
    for(const a of ACCOUNTS)delete rolledFrom[a];
    send('ui:imported',{store:publicData(),summary:'Portfolio synced'});
  }
});
})();

}
