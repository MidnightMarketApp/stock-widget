// STOCK_WIDGET_MAIN — Midnight Market for iPhone (runs in the Scriptable app)
// Built automatically; edit mobile/core.js in the project, not this file.
const VERSION = __VERSION__;
const HTML = __HTML__;

// The GitHub account moved to MidnightMarketApp: point the pasted loader script at the new address (one-time fix).
try {
  const dir = module.filename.substring(0, module.filename.lastIndexOf('/'));
  const lfm = module.filename.includes('/Mobile Documents/') ? FileManager.iCloud() : FileManager.local();
  for (const n of lfm.listContents(dir)) {
    if (!n.endsWith('.js')) continue;
    const p = lfm.joinPath(dir, n);
    if (lfm.isFileStoredIniCloud(p) && !lfm.isFileDownloaded(p)) continue;
    const t = lfm.readString(p);
    if (t && t.includes('stock-widget-core.js') && t.includes('XXgamerman46XX/stock-widget')) lfm.writeString(p, t.split('XXgamerman46XX/stock-widget').join('MidnightMarketApp/stock-widget'));
  }
} catch (e) { /* not important: GitHub also redirects the old address */ }

const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const ACCT_LABEL = { individual: 'Individual', roth: 'Roth IRA' };
const DEFAULTS = {
  accounts: { individual: [], roth: [] },
  activeAccount: 'individual',
  refreshSeconds: 5,
  displayMode: 0,
  theme: 'oled',
  watchlist: [],
  alerts: [],
  history: [],
  view: 'list'
};

// ---------- storage (on this iPhone only) ----------
const fm = FileManager.local();
const DATA = fm.joinPath(fm.documentsDirectory(), 'stock-widget-data.json');
function loadStore() {
  try {
    const d = { ...DEFAULTS, ...JSON.parse(fm.readString(DATA)) };
    d.accounts = { individual: [], roth: [], ...(d.accounts || {}) };
    return d;
  } catch (e) { return JSON.parse(JSON.stringify(DEFAULTS)); }
}
function saveStore(s) { fm.writeString(DATA, JSON.stringify(s)); }

// ---------- quotes (Yahoo Finance, same as desktop) ----------
function period(m, name) {
  const tp = m.tradingPeriods && m.tradingPeriods[name];
  const p = Array.isArray(tp) ? (Array.isArray(tp[0]) ? tp[0][0] : tp[0]) : null;
  return p || (m.currentTradingPeriod && m.currentTradingPeriod[name]) || null;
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

async function fetchQuote(symbol) {
  const qs = 'range=1d&interval=1m&includePrePost=true';
  let lastErr;
  for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
    try {
      const req = new Request(`https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?${qs}&_=${Date.now()}`);
      req.headers = { 'User-Agent': UA, Accept: 'application/json' };
      req.timeoutInterval = 12;
      let j = null;
      try { j = await req.loadJSON(); } catch (e) { j = null; }
      const status = req.response ? req.response.statusCode : 0;
      const res = j && j.chart && j.chart.result && j.chart.result[0];
      if (!res) {
        const desc = (j && j.chart && j.chart.error && j.chart.error.description) || `HTTP ${status}`;
        if (status === 404 || /No data found/i.test(desc)) { const e = new Error('Unknown ticker'); e.fatal = true; throw e; }
        throw new Error(desc);
      }
      const m = res.meta || {};
      const ts = res.timestamp || [];
      const cl = (res.indicators && res.indicators.quote && res.indicators.quote[0] && res.indicators.quote[0].close) || [];
      const reg = period(m, 'regular');
      const spark = [];
      let lastIdx = -1;
      for (let i = 0; i < ts.length; i++) {
        if (cl[i] == null) continue;
        lastIdx = i;
        if (!reg || (ts[i] >= reg.start && ts[i] < reg.end)) spark.push(cl[i]);
      }
      const price = m.regularMarketPrice != null ? m.regularMarketPrice : (spark.length ? spark[spark.length - 1] : null);
      const prevClose = m.chartPreviousClose != null ? m.chartPreviousClose : (m.previousClose != null ? m.previousClose : price);
      let extPrice = null, extSession = null, extTime = null;
      if (reg && lastIdx >= 0 && price != null) {
        const t = ts[lastIdx];
        if (t >= reg.end) extSession = 'post';
        else if (t < reg.start) extSession = 'pre';
        if (extSession) { extPrice = cl[lastIdx]; extTime = t * 1000; }
      }
      const session = sessionNow(m);
      return {
        symbol: symbol.toUpperCase(),
        name: m.shortName || m.longName || symbol.toUpperCase(),
        price, prevClose, extPrice, extSession, extTime,
        currency: m.currency || 'USD',
        spark: spark.length >= 2 ? spark : cl.filter(v => v != null),
        session, marketOpen: session === 'open',
        time: m.regularMarketTime ? m.regularMarketTime * 1000 : Date.now(),
        dayHigh: m.regularMarketDayHigh != null ? m.regularMarketDayHigh : null,
        dayLow: m.regularMarketDayLow != null ? m.regularMarketDayLow : null,
        wkHigh: m.fiftyTwoWeekHigh != null ? m.fiftyTwoWeekHigh : null,
        wkLow: m.fiftyTwoWeekLow != null ? m.fiftyTwoWeekLow : null,
        volume: m.regularMarketVolume != null ? m.regularMarketVolume : null
      };
    } catch (e) {
      lastErr = e;
      if (e.fatal) break;
    }
  }
  throw lastErr || new Error('Failed');
}

async function fetchQuotes(symbols) {
  return Promise.all(symbols.map(s => fetchQuote(s)
    .then(data => ({ symbol: s, ok: true, data }))
    .catch(e => ({ symbol: s, ok: false, error: String((e && e.message) || e) }))));
}

// ---------- charts ----------
const CHART_RANGES = { live: '1m', week: '5m', pm1: '60m', pm3: '60m', py1: '1d', py5: '1d', '1d': '5m', '5d': '15m', '1mo': '1d', '3mo': '1d', '6mo': '1d', '1y': '1d', '5y': '1wk' };
async function fetchChart(symbol, range) {
  const interval = CHART_RANGES[range];
  if (!interval) throw new Error('bad range');
  let lastErr;
  for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
    try {
      const req = new Request(`https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?range=${({ live: '1d', week: '5d', pm1: '1mo', pm3: '3mo', py1: '1y', py5: '5y' })[range] || range}&interval=${interval}&includePrePost=${range === 'live'}&_=${Date.now()}`);
      req.headers = { 'User-Agent': UA, Accept: 'application/json' };
      req.timeoutInterval = 15;
      const j = await req.loadJSON();
      const res = j && j.chart && j.chart.result && j.chart.result[0];
      if (!res) throw new Error((j && j.chart && j.chart.error && j.chart.error.description) || 'No data');
      const ts = res.timestamp || [];
      const cl = (res.indicators && res.indicators.quote && res.indicators.quote[0] && res.indicators.quote[0].close) || [];
      const points = [];
      for (let i = 0; i < ts.length; i++) if (cl[i] != null) points.push({ t: ts[i] * 1000, v: cl[i] });
      const meta = res.meta || {};
      return { points, prevClose: meta.chartPreviousClose != null ? meta.chartPreviousClose : (meta.previousClose != null ? meta.previousClose : null) };
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('Failed');
}

// ---------- overnight prices (Alpaca); secret kept in the iOS Keychain ----------
const KC_ID = 'stockwidget_alpaca_id', KC_SECRET = 'stockwidget_alpaca_secret';
function alpacaCreds() {
  try { if (Keychain.contains(KC_ID) && Keychain.contains(KC_SECRET)) return { id: Keychain.get(KC_ID), secret: Keychain.get(KC_SECRET) }; } catch (e) {}
  return null;
}
async function fetchOvernight(symbols) {
  const c = alpacaCreds();
  if (!c) throw new Error('No Alpaca key saved');
  const req = new Request(`https://data.alpaca.markets/v2/stocks/quotes/latest?symbols=${encodeURIComponent(symbols.join(','))}&feed=overnight`);
  req.headers = { 'APCA-API-KEY-ID': c.id, 'APCA-API-SECRET-KEY': c.secret, Accept: 'application/json' };
  req.timeoutInterval = 10;
  let j = null;
  try { j = await req.loadJSON(); } catch (e) {}
  const st = req.response ? req.response.statusCode : 0;
  if (st === 401 || st === 403) throw new Error("Alpaca didn't accept the key. Check the Key ID and Secret.");
  if (st === 429) throw new Error('Alpaca rate limit, slowing down');
  if (!j || st >= 400) throw new Error('Alpaca error ' + st);
  const out = {};
  for (const sym of Object.keys(j.quotes || {})) {
    const q = j.quotes[sym], bp = +q.bp, ap = +q.ap;
    if (!(bp > 0 && ap > 0 && ap >= bp)) continue;
    out[sym] = { price: +((bp + ap) / 2).toFixed(4), bid: bp, ask: ap, time: Date.parse(q.t) || Date.now() };
  }
  return out;
}

// ---------- Discord link (tickers only) ----------
function b64urlDecode(x) { x = x.replace(/-/g, '+').replace(/_/g, '/'); while (x.length % 4) x += '='; return decodeURIComponent(escape(atob(x))); }
const ownTickers = (store) => [...new Set(Object.values(store.accounts || {}).reduce((a, l) => a.concat(l || []), []).map(h => String(h.symbol).toUpperCase()))].sort();
async function discordSync(store) {
  const link = store.discordLink;
  if (!link) return { ok: false };
  const tickers = ownTickers(store);
  const req = new Request(link.w);
  req.method = 'POST';
  req.headers = { 'Content-Type': 'application/json' };
  req.body = JSON.stringify({ username: 'Midnight Market widget', content: JSON.stringify({ mm: 1, u: link.u, t: link.t, tickers }) });
  await req.loadString();
  const st = req.response ? req.response.statusCode : 0;
  if (st >= 300) throw new Error('Discord said ' + st + (st === 404 ? ' (the link expired; run /link again)' : ''));
  return { ok: true, count: tickers.length };
}

function notifyNow(title, body) {
  try { const n = new Notification(); n.title = title; n.body = body; n.sound = 'default'; n.schedule(); } catch (e) {}
}

// ---------- Fidelity CSV import (same rules as desktop) ----------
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
  const out = new Map();
  for (const r of rows.slice(hi + 1)) {
    const sym = (r[iSym] || '').trim().toUpperCase();
    if (!sym || /pending/i.test(sym) || sym.endsWith('**')) continue;
    if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(sym)) continue;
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
    symbol, shares: +a.shares.toFixed(6),
    cost: a.costKnown && a.shares ? +(a.cost / a.shares).toFixed(4) : null
  }));
  return [...out].map(([name, agg]) => ({ name, holdings: toList(agg) })).filter(g => g.holdings.length);
}

async function importCsv() {
  let paths;
  try { paths = await DocumentPicker.open(['public.comma-separated-values-text', 'public.plain-text', 'public.data']); }
  catch (e) { return { canceled: true }; }
  if (!paths || !paths.length) return { canceled: true };
  const p = paths[0];
  try {
    const groups = parseFidelityPositions(FileManager.local().readString(p));
    if (!groups.length) return { error: 'No stock positions found in that file.' };
    return { groups, file: p.split('/').pop() };
  } catch (e) { return { error: e.message }; }
}

// ---------- full-screen app: the desktop widget's own HTML in a WebView ----------
const sleep = (ms) => new Promise(r => Timer.schedule(ms, false, r));
const withTimeout = (p, ms, fallback) => Promise.race([p, sleep(ms).then(() => fallback)]);

async function runApp() {
  let store = loadStore();
  store.discordLinked = !!store.discordLink;
  const pubInit = { ...store }; delete pubInit.discordLink;
  const wv = new WebView();
  await wv.loadHTML(HTML.replace('/*__INIT__*/', `window.__INIT = ${JSON.stringify(pubInit)};`));
  discordSync(store).catch(() => {});

  const reply = (id, value) => withTimeout(
    wv.evaluateJavaScript(`__bridgeResolve(${id}, ${JSON.stringify(JSON.stringify(value === undefined ? null : value))})`), 3000, null
  ).catch(() => {});

  const handle = async (m) => {
    let res;
    try {
      if (m.type === 'quotes') res = await fetchQuotes(m.symbols || []);
      else if (m.type === 'save') {
        const before = JSON.stringify(ownTickers(store));
        store = { ...m.store, discordLink: store.discordLink };
        saveStore(store);
        if (JSON.stringify(ownTickers(store)) !== before) discordSync(store).catch(() => {});
        res = true;
      }
      else if (m.type === 'discordLink') {
        try {
          const mm = String(m.code || '').trim().match(/^MM1-([A-Za-z0-9_-]+)$/);
          if (!mm) throw new Error("That doesn't look like a link code. Type /link in the Midnight Market Discord to get one.");
          const j = JSON.parse(b64urlDecode(mm[1]));
          if (!/^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/[\w-]+$/.test(j.w || '') || !/^\d+$/.test(j.u || '') || !j.t) throw new Error('That link code is damaged. Copy it again from Discord.');
          store.discordLink = { w: j.w, u: j.u, t: j.t };
          store.discordLinked = true;
          saveStore(store);
          const r = await discordSync(store);
          const pub = { ...store }; delete pub.discordLink;
          res = { ok: true, count: r.count, store: pub };
        } catch (e) { res = { ok: false, error: e.message }; }
      }
      else if (m.type === 'discordUnlink') {
        delete store.discordLink; store.discordLinked = false; saveStore(store);
        const pub = { ...store }; res = pub;
      }
      else if (m.type === 'import') res = await importCsv();
      else if (m.type === 'chart') res = await fetchChart(m.symbol, m.range);
      else if (m.type === 'notify') { notifyNow(m.title, m.body); res = true; }
      else if (m.type === 'overnight') res = await fetchOvernight(m.symbols || []);
      else if (m.type === 'alpacaSet') {
        const id = String(m.id || '').trim(), secret = String(m.secret || '').trim();
        if (!id) { try { Keychain.remove(KC_ID); } catch (e) {} try { Keychain.remove(KC_SECRET); } catch (e) {} store.alpacaKeyId = null; }
        else { Keychain.set(KC_ID, id); if (secret) Keychain.set(KC_SECRET, secret); store.alpacaKeyId = id; }
        store.hasAlpaca = !!alpacaCreds();
        saveStore(store);
        res = store;
      }
      else res = null;
    } catch (e) { res = { __error: String((e && e.message) || e) }; }
    await reply(m.id, res);
  };

  let open = true;
  wv.present(true).then(() => { open = false; }, () => { open = false; });
  while (open) {
    let raw = '[]';
    try { raw = await withTimeout(wv.evaluateJavaScript('typeof __bridgeDrain === "function" ? __bridgeDrain() : "[]"'), 2500, '[]'); }
    catch (e) { raw = '[]'; }
    let msgs = [];
    try { msgs = JSON.parse(raw || '[]'); } catch (e) {}
    for (const m of msgs) handle(m);   // don't await: quotes and saves run side by side
    await sleep(150);
  }
}

// ---------- home-screen widget (native) ----------
const C = {
  green: new Color('#30d158'), red: new Color('#ff453a'), ext: new Color('#bf8cff'),
  text: new Color('#f5f5f7'), muted: new Color('#8e8e93'), label: new Color('#a8a8ae')
};
const money = (v) => (v == null || !isFinite(v)) ? '—' : '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (v) => (v == null || !isFinite(v)) ? '—' : (v >= 0 ? '+' : '−') + money(v);
const arrowPct = (v) => (v == null || !isFinite(v)) ? '' : (v > 0 ? '▲ ' : v < 0 ? '▼ ' : '') + Math.abs(v * 100).toFixed(2) + '%';
const signedPct = (v) => (v == null || !isFinite(v)) ? '—' : (v >= 0 ? '+' : '−') + Math.abs(v * 100).toFixed(2) + '%';
const tone = (v) => (v == null || !isFinite(v) || Math.abs(v) < 1e-9) ? C.muted : (v > 0 ? C.green : C.red);

function mergeBySymbol(list) {
  const m = new Map();
  for (const h of list) {
    const sym = String(h.symbol).toUpperCase(), sh = +h.shares || 0;
    const cost = h.cost === '' || h.cost == null ? null : +h.cost;
    const c = m.get(sym) || { symbol: sym, shares: 0, costTotal: 0, costKnown: true };
    c.shares += sh;
    if (cost == null) c.costKnown = false; else c.costTotal += cost * sh;
    m.set(sym, c);
  }
  return [...m.values()].map(c => ({ symbol: c.symbol, shares: c.shares, cost: c.costKnown && c.shares ? c.costTotal / c.shares : null }));
}

function computeTotals(holdings, quotes) {
  let value = 0, prev = 0, life = 0, basis = 0, ext = 0, extBase = 0, any = false, anyLife = false, anyExt = false, extSession = 'post';
  const rows = [];
  for (const h of holdings) {
    const q = quotes[h.symbol];
    if (!q || q.price == null) continue;
    any = true;
    const sh = h.shares, pc = q.prevClose != null ? q.prevClose : q.price;
    const v = sh * q.price;
    value += v; prev += sh * pc;
    if (h.cost != null) { anyLife = true; life += sh * (q.price - h.cost); basis += sh * h.cost; }
    if (q.extPrice != null) { anyExt = true; ext += sh * (q.extPrice - q.price); extBase += v; if (q.extSession === 'pre') extSession = 'pre'; }
    rows.push({ symbol: h.symbol, name: q.name, value: v, price: q.price, dayPct: pc ? (q.price - pc) / pc : 0,
      extPrice: q.extPrice, extPct: q.extPrice != null && q.price ? (q.extPrice - q.price) / q.price : null, extSession: q.extSession });
  }
  rows.sort((a, b) => b.value - a.value);
  return {
    any, value, rows,
    dayGain: value - prev, dayPct: prev ? (value - prev) / prev : 0,
    lifeGain: anyLife ? life : null, lifePct: anyLife && basis ? life / basis : null,
    extGain: anyExt ? ext : null, extPct: anyExt && extBase ? ext / extBase : null, extSession
  };
}

function txt(stack, s, size, opts = {}) {
  const t = stack.addText(s);
  t.font = opts.weight === 'regular' ? Font.systemFont(size) : opts.weight === 'semibold' ? Font.semiboldSystemFont(size) : Font.boldSystemFont(size);
  t.textColor = opts.color || C.text;
  t.lineLimit = 1;
  t.minimumScaleFactor = opts.scale || 0.6;
  return t;
}

function statBlock(parent, label, amt, pct, labelColor, size) {
  const s = parent.addStack(); s.layoutVertically(); s.spacing = 0;
  txt(s, label.toUpperCase(), size.lbl, { color: labelColor || C.label });
  txt(s, signed(amt), size.amt, { color: tone(amt) });
  txt(s, arrowPct(pct), size.pct, { color: tone(pct), weight: 'semibold' });
  return s;
}

const etDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d);

// Check price alerts in the background (runs every time iOS refreshes a widget)
function checkAlertsBackground(store, quotes) {
  let changed = false;
  const today = etDate();
  for (const a of store.alerts || []) {
    const q = quotes[a.symbol];
    if (!a.active || !q || q.price == null) continue;
    const p = q.extPrice != null ? q.extPrice : q.price;
    const prev = q.prevClose != null ? q.prevClose : q.price;
    const pct = prev ? (p - prev) / prev : 0;
    let msg = null;
    if (a.type === 'above' && p >= a.value) msg = `${a.symbol} rose above ${money(a.value)} — now ${money(p)}`;
    else if (a.type === 'below' && p <= a.value) msg = `${a.symbol} fell below ${money(a.value)} — now ${money(p)}`;
    else if (a.type === 'move' && Math.abs(pct * 100) >= a.value && a.firedDay !== today)
      msg = `${a.symbol} is ${pct >= 0 ? 'up' : 'down'} ${Math.abs(pct * 100).toFixed(2)}% today — ${money(p)}`;
    if (!msg) continue;
    changed = true;
    if (a.type === 'move') a.firedDay = today; else { a.active = false; a.firedAt = Date.now(); }
    notifyNow('Stock Alert: ' + a.symbol, msg);
  }
  if (changed) saveStore(store);
}

function lockScreenWidget(family, t, title) {
  const w = new ListWidget();
  const short = (v) => v == null ? '—' : (v >= 0 ? '+' : '−') + '$' + Math.abs(v).toLocaleString('en-US', Math.abs(v) >= 1000 ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (family === 'accessoryInline') {
    const s = t.any ? `${money(t.value).replace(/\.\d\d$/, '')} ${t.dayGain >= 0 ? '▲' : '▼'} ${short(t.dayGain)}` : 'Midnight Market';
    txt(w, s, 12, { weight: 'semibold' });
    return w;
  }
  if (family === 'accessoryCircular') {
    w.addAccessoryWidgetBackground = true;
    const st = w.addStack(); st.layoutVertically(); st.centerAlignContent();
    const top = txt(st, t.dayGain >= 0 ? '▲' : '▼', 10); top.centerAlignText();
    const mid = txt(st, t.any ? Math.abs(t.dayPct * 100).toFixed(1) + '%' : '—', 14, { scale: 0.5 }); mid.centerAlignText();
    const lab = txt(st, 'TODAY', 7, { weight: 'semibold' }); lab.centerAlignText();
    return w;
  }
  // accessoryRectangular
  txt(w, t.any ? money(t.value) : title, 15, { scale: 0.6 });
  txt(w, `Today ${short(t.dayGain)}  ${t.any ? arrowPct(t.dayPct) : ''}`, 11, { weight: 'semibold', scale: 0.6 });
  if (t.extGain != null) txt(w, `${t.extSession === 'pre' ? 'Pre-Mkt' : 'After Hrs'} ${short(t.extGain)}  ${arrowPct(t.extPct)}`, 11, { weight: 'semibold', scale: 0.6 });
  else if (t.lifeGain != null) txt(w, `All time ${short(t.lifeGain)}`, 11, { weight: 'semibold', scale: 0.6 });
  return w;
}

async function buildWidget() {
  const store = loadStore();
  const family = config.widgetFamily || 'large';
  const param = String(args.widgetParameter || '').toLowerCase();
  const only = param.includes('roth') ? 'roth' : param.includes('ind') ? 'individual' : null;
  const raw = only ? store.accounts[only] : [...store.accounts.individual, ...store.accounts.roth];
  const holdings = mergeBySymbol(raw);

  const quotes = {};
  const alertSyms = (store.alerts || []).filter(a => a.active).map(a => a.symbol);
  const fetchSyms = [...new Set([...holdings.map(h => h.symbol), ...alertSyms])];
  if (fetchSyms.length) {
    for (const r of await fetchQuotes(fetchSyms)) if (r.ok) quotes[r.symbol] = r.data;
  }
  checkAlertsBackground(store, quotes);
  const t = computeTotals(holdings, quotes);
  if (family.startsWith('accessory')) {
    const lw = lockScreenWidget(family, t, only ? ACCT_LABEL[only] : 'Portfolio');
    lw.refreshAfterDate = new Date(Date.now() + 5 * 60 * 1000);
    return lw;
  }
  const sessions = Object.values(quotes).map(q => q.session);
  const sess = ['open', 'pre', 'post'].find(s => sessions.includes(s)) || 'closed';

  const w = new ListWidget();
  w.backgroundColor = new Color(store.theme === 'default' ? '#18181b' : '#000000');
  w.refreshAfterDate = new Date(Date.now() + (sess === 'closed' ? 30 : 5) * 60 * 1000);
  w.setPadding(14, 15, 12, 15);

  const title = only ? ACCT_LABEL[only] : 'Total Portfolio';
  const statusText = { open: 'Open', pre: 'Pre-Market', post: 'After Hours', closed: 'Closed' }[sess];
  const statusColor = sess === 'open' ? C.green : (sess === 'pre' || sess === 'post') ? C.ext : C.muted;

  if (!holdings.length) {
    txt(w, title, 12, { color: C.label });
    w.addSpacer(6);
    const e = txt(w, 'Tap to add your stocks', 14, { color: C.muted, weight: 'semibold' });
    e.lineLimit = 2;
    return w;
  }

  // header row
  const head = w.addStack(); head.centerAlignContent();
  txt(head, title, family === 'small' ? 11 : 12, { color: C.label });
  head.addSpacer();
  txt(head, '● ' + statusText, family === 'small' ? 9 : 10, { color: statusColor, weight: 'semibold' });

  txt(w, t.any ? money(t.value) : '…', family === 'small' ? 22 : family === 'medium' ? 24 : 30, { scale: 0.5 });

  const sz = family === 'large' ? { lbl: 9, amt: 15, pct: 11 } : { lbl: 8, amt: 12, pct: 10 };
  const hasExt = t.extGain != null;
  const extLabel = t.extSession === 'pre' ? 'Pre-Market' : 'After Hours';

  if (family === 'small') {
    w.addSpacer(4);
    const line = (label, amt, pct, lc) => {
      txt(w, label.toUpperCase(), 8, { color: lc || C.label });
      const r = w.addStack(); r.centerAlignContent(); r.spacing = 4;
      txt(r, signed(amt), 12, { color: tone(amt) });
      txt(r, arrowPct(pct), 9, { color: tone(pct), weight: 'semibold' });
    };
    line('Today', t.dayGain, t.dayPct);
    if (t.lifeGain != null) line('All Time', t.lifeGain, t.lifePct);
    if (hasExt) line(extLabel, t.extGain, t.extPct, C.ext);
    w.addSpacer();
    return w;
  }

  // medium + large: stat blocks in a row
  w.addSpacer(family === 'large' ? 8 : 4);
  const stats = w.addStack(); stats.spacing = family === 'large' ? 14 : 10;
  statBlock(stats, 'Today', t.dayGain, t.dayPct, null, sz);
  if (t.lifeGain != null) statBlock(stats, 'All Time', t.lifeGain, t.lifePct, null, sz);
  if (hasExt) statBlock(stats, extLabel, t.extGain, t.extPct, C.ext, sz);

  if (family === 'medium') { w.addSpacer(); return w; }

  // large: holdings list
  w.addSpacer(10);
  const maxRows = t.rows.some(r => r.extPrice != null) ? 5 : 7;
  for (const r of t.rows.slice(0, maxRows)) {
    const row = w.addStack(); row.centerAlignContent();
    const left = row.addStack(); left.layoutVertically();
    txt(left, r.symbol, 14);
    if (r.extPrice != null) txt(left, (r.extSession === 'pre' ? 'Pre-Mkt ' : 'After Hrs ') + money(r.extPrice) + '  ' + signedPct(r.extPct), 9, { color: C.ext, weight: 'semibold' });
    else txt(left, r.name, 9, { color: C.muted, weight: 'regular' });
    row.addSpacer();
    const right = row.addStack(); right.layoutVertically();
    const p = txt(right, money(r.price), 13, { weight: 'semibold' }); p.rightAlignText();
    const d = txt(right, signedPct(r.dayPct), 11, { color: tone(r.dayPct), weight: 'semibold' }); d.rightAlignText();
    w.addSpacer(6);
  }
  w.addSpacer();
  const df = new DateFormatter(); df.useShortTimeStyle(); df.useNoDateStyle();
  const foot = txt(w, 'Updated ' + df.string(new Date()), 9, { color: C.muted, weight: 'regular' });
  foot.rightAlignText();
  return w;
}

module.exports = async function main() {
  if (config.runsInWidget) {
    Script.setWidget(await buildWidget());
  } else {
    await runApp();
  }
  Script.complete();
};
module.exports.VERSION = VERSION;
module.exports._test = { parseFidelityPositions, computeTotals, mergeBySymbol, buildWidget, fetchQuote };
