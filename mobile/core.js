// STOCK_WIDGET_MAIN — Midnight Market for iPhone (runs in the Scriptable app)
// Built automatically; edit mobile/core.js in the project, not this file.
const VERSION = __VERSION__;
const HTML = __HTML__;

const portalConfig = {"url": "https://lxgplgqzbvxlfrvazgga.supabase.co", "publishable": "sb_publishable_WZHTojaHHueihQZ0DY9yzA_7O-lr2sA"};
const cleanCode = s => String(s || '').trim().toUpperCase();
const validUID = s => typeof s === 'string' && /^\d{15,22}$/.test(s);
const validDevice = s => typeof s === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s);
const validToken = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
const validInputs = (code,key) => /^MM-D-[0-9A-F]{32}$/.test(code) && (!key || /^MM-L-[0-9A-F]{32}$/.test(key));
const licenseMessage = {
  signed_out: 'Use /mystocks in Discord, then Account & sync → Get sign-in code.',
  invalid: 'Paste a valid Discord code and, for first activation, your license key.',
  denied: 'Check your license and get a fresh code in Discord.',
  license_required: 'Enter the license key issued to this Discord account.',
  wrong_account: 'Sign in with the Discord account linked to this portfolio.',
  storage: 'Could not open this device’s portfolio. Your saved data is unchanged.',
  unavailable: 'Could not verify access. Check your connection and try again.'
};
function validateGrant(r) {
  if (r && r.error) return {error: Object.hasOwn(licenseMessage, r.error) ? r.error : 'unavailable'};
  if (!r || !validUID(r.uid) || !validDevice(r.device) || !Number.isSafeInteger(r.rev) || r.rev < 0 ||
      typeof r.sessionEnds !== 'string' || !(r.expires === null || typeof r.expires === 'string'))
    return {error:'unavailable'};
  const until = Math.min(Date.parse(r.sessionEnds), r.expires === null ? Infinity : Date.parse(r.expires));
  if (!(until > Date.now())) return {error:'denied'};
  return {uid:r.uid, device:r.device, rev:r.rev, until};
}
async function checkSession(store, rpc, label, mint, inputs) {
  const owner = await store.owner();
  if (owner != null && !validUID(owner)) return {error:'wrong_account'};
  let token, device;
  if (inputs) {
    if (!validInputs(inputs.code, inputs.key)) return {error:'invalid'};
    token = await mint();
    if (!validToken(token)) return {error:'unavailable'};
  } else {
    const saved = await store.get();
    if (!saved) return {error:'signed_out'};
    if (!owner || owner !== saved.uid || !validDevice(saved.device) || !validToken(saved.token))
      return {error:'wrong_account'};
    ({token, device} = saved);
  }
  const result = validateGrant(await rpc(inputs ?
    {op:'redeem', label, token, code:inputs.code, key:inputs.key} : {op:'status', token}));
  if (result.error) return result;
  if ((owner && owner !== result.uid) || (device && device !== result.device)) {
    if (inputs) await rpc({op:'logout',token}).catch(()=>{});
    return {error:'wrong_account'};
  }
  if (inputs) {
    try {
      await store.save({uid:result.uid, device:result.device, token});
    } catch (e) {
      await rpc({op:'logout',token}).catch(()=>{});
      return {error:'unavailable'};
    }
  }
  return result;
}

const ownerKey = 'midnightmarket_license_owner_v1';
const sessionKey = 'midnightmarket_license_session_v1';
const secureSession = {
  owner: () => Keychain.contains(ownerKey) ? Keychain.get(ownerKey) : null,
  get: () => Keychain.contains(sessionKey) ? JSON.parse(Keychain.get(sessionKey)) : null,
  save(session) {
    Keychain.set(ownerKey, session.uid);
    Keychain.set(sessionKey, JSON.stringify(session));
    if (this.owner() !== session.uid || this.get()?.token !== session.token) throw Error('locked');
  }
};
async function mintSession() {
  const view = new WebView();
  await view.loadHTML('<!DOCTYPE html><title>Midnight Market</title>');
  return await view.evaluateJavaScript("Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('')");
}
async function portalRequest(args,chart=false) {
  const req = new Request(portalConfig.url + '/rest/v1/rpc/'+(chart===true?'mm_chart':'mm_portal'));
  req.method = 'POST';
  req.headers = { 'Content-Type':'application/json', apikey:portalConfig.publishable };
  req.body = JSON.stringify({args});
  req.timeoutInterval = 12;
  req.onRedirect = () => null;
  const response = await req.loadJSON();
  if (req.response?.statusCode !== 200) throw Error('unavailable');
  return response;
}
let chartIdentity = null;
let allowedUntil = 0, checkAfter = 0;
const licensed = () => allowedUntil > Date.now();
function ensureLicensed() {
  if (!licensed()) throw Error('Open Midnight Market to verify your license.');
}
async function verifyLicense(inputs) {
  let result;
  try {
    result = await checkSession(secureSession,portalRequest,'Scriptable',mintSession,inputs);
  } catch (e) { result = {error:'unavailable'}; }
  chartIdentity=result.error?null:{uid:result.uid,device:result.device,rev:result.rev};
  allowedUntil = result.error ? 0 : Math.min(result.until, Date.now()+90000);
  checkAfter = Math.min(allowedUntil, Date.now()+60000);
  return result.error;
}
async function openLicense() {
  let issue = await verifyLicense();
  while (issue && config.runsInApp && !config.runsInWidget) {
    const prompt = new Alert();
    prompt.title = 'Midnight Market';
    prompt.message = licenseMessage[issue];
    prompt.addSecureTextField('Discord code · MM-D-…');
    prompt.addSecureTextField('Key · first activation only · MM-L-…');
    prompt.addAction('Continue');
    if (issue === 'unavailable') prompt.addAction('Check again');
    prompt.addCancelAction('Cancel');
    const choice = await prompt.presentAlert();
    if (choice < 0) return false;
    issue = await verifyLicense(choice === 0 ?
      {code:cleanCode(prompt.textFieldValue(0)),key:cleanCode(prompt.textFieldValue(1))} : null);
  }
  return licensed();
}
function lockedWidget() {
  const w = new ListWidget();
  w.addText('Open Midnight Market to verify your license');
  w.refreshAfterDate = new Date(Date.now()+900000);
  return w;
}
function marketRequest(url) {
  ensureLicensed();
  return new Request(url);
}


const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const ACCT_LABEL = { individual: 'Individual', roth: 'Roth IRA' };
const DEFAULTS = {
  accounts: { individual: [], roth: [] },
  activeAccount: 'individual',
  refreshSeconds: 2,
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
// small saved caches shared by the app and the widgets (like the portfolio chart's live samples)
const kvFile = (k) => /^[a-z0-9-]{1,40}$/.test(String(k)) ? fm.joinPath(fm.documentsDirectory(), 'stock-widget-cache-' + k + '.json') : null;
function kvRead(k) { ensureLicensed(); const f = kvFile(k); try { return f && fm.fileExists(f) ? JSON.parse(fm.readString(f)) : null; } catch (e) { return null; } }
function kvWrite(k, v) { ensureLicensed(); const f = kvFile(k); if (!f) return false; try { fm.writeString(f, JSON.stringify(v)); return true; } catch (e) { return false; } }
function loadStore() { ensureLicensed();
  try {
    const d = { ...DEFAULTS, ...JSON.parse(fm.readString(DATA)) };
    d.accounts = { individual: [], roth: [], ...(d.accounts || {}) };
    return d;
  } catch (e) { return JSON.parse(JSON.stringify(DEFAULTS)); }
}
function saveStore(s) { ensureLicensed(); fm.writeString(DATA, JSON.stringify(s)); }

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
      const req = marketRequest(`https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?${qs}&_=${Date.now()}`);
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
        currency: m.currency || 'USD', instrumentType:m.instrumentType,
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
      const req = marketRequest(`https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?range=${({ live: '1d', week: '5d', pm1: '1mo', pm3: '3mo', py1: '1y', py5: '5y' })[range] || range}&interval=${interval}&includePrePost=${range === 'live'}&_=${Date.now()}`);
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
      return { points, currency:meta.currency || null, instrumentType:meta.instrumentType, prevClose: meta.chartPreviousClose != null ? meta.chartPreviousClose : (meta.previousClose != null ? meta.previousClose : null) };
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
  const req = marketRequest(`https://data.alpaca.markets/v2/stocks/quotes/latest?symbols=${encodeURIComponent(symbols.join(','))}&feed=overnight`);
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
  if (!link || store.discordShare === false) return { ok: false };
  const tickers = ownTickers(store);
  const req = marketRequest(link.w);
  req.method = 'POST';
  req.headers = { 'Content-Type': 'application/json' };
  req.body = JSON.stringify({ username: 'Midnight Market widget', content: JSON.stringify({ mm: 1, u: link.u, t: link.t, tickers }) });
  await req.loadString();
  const st = req.response ? req.response.statusCode : 0;
  if (st >= 300) throw new Error('Discord said ' + st + (st === 404 ? ' (the link expired; run /link again)' : ''));
  return { ok: true, count: tickers.length };
}

function notifyNow(title, body) { ensureLicensed();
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
  const accessGuard = "\n(() => {\n  let expires, paused = false;\n  const cover = () => {\n    clearTimeout(expires);\n    document.body.hidden = true;\n    document.body.style.setProperty('display','none','important');\n    paused = true;\n  };\n  window.__licensePaused = () => paused;\n  window.__licenseDeadline = until => {\n    if (document.hidden || until <= Date.now()) return cover();\n    document.body.hidden = false;\n    document.body.style.removeProperty('display');\n    paused = false;\n    clearTimeout(expires);\n    expires = setTimeout(cover,until-Date.now());\n  };\n  window.__licenseLock = () => {\n    cover();\n    document.body.replaceChildren();\n    document.body.textContent = 'License check failed. Close and reopen Midnight Market to sign in.';\n    document.body.style.cssText = 'display:block!important;background:#090b19;color:white;padding:80px 24px;font:18px system-ui';\n    document.body.hidden = false;\n  };\n  document.addEventListener('visibilitychange',() => { if (document.hidden) cover(); });\n  window.__licenseDeadline(__UNTIL__);\n})();\n".replace('__UNTIL__',String(allowedUntil));
  await wv.loadHTML(HTML.replace('/*__INIT__*/', () => accessGuard + `window.__INIT = ${JSON.stringify(pubInit).replace(/</g,'\\u003c')};`), 'https://midnight-market.invalid/');
  discordSync(store).catch(() => {});

  const reply = (id, value) => withTimeout(
    wv.evaluateJavaScript(`__bridgeResolve(${id}, ${JSON.stringify(JSON.stringify(value === undefined ? null : value))})`), 3000, null
  ).catch(() => {});

  const handle = async (m) => {
    if (!licensed()) return;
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
          store.discordLinked = true; store.discordShare = true;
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
      else if (m.type === 'eps') {
        const sym=String(m.symbol).toUpperCase();
        const req=marketRequest('https://quote-feed.zacks.com/index?t='+encodeURIComponent(sym));
        req.timeoutInterval=8;
        const payload=await req.loadJSON();
        const row=payload?.[sym];
        const number=v=>{
          const n=parseFloat(String(v ?? '').replace(/[$,\s]/g,''));
          return Number.isFinite(n)?n:null;
        };
        res={eps:number(row?.source?.sungard?.earnings),fpe:number(row?.pe_f1)};
      }
      else if (m.type === 'notify') { notifyNow(m.title, m.body); res = true; }
      else if (m.type === 'overnight') res = await fetchOvernight(m.symbols || []);

      else if (m.type === 'chartGrant') res=chartIdentity;
      else if (m.type === 'chartCredentials' || m.type === 'chartRpc') {
        const cred=secureSession.get();
        if(!chartIdentity||!cred||cred.uid!==m.uid||cred.uid!==chartIdentity.uid||cred.device!==chartIdentity.device)
          throw Error('denied');
        const item='midnightmarket_chart_v1_'+cred.uid;
        const valid=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
        if(m.type==='chartCredentials'){
          if(m.forget===true){
            if(Keychain.contains(item))Keychain.remove(item);
            res={ok:!Keychain.contains(item)};
          }else if(valid(m.key)&&valid(m.proof)){
            const val=JSON.stringify({key:m.key,proof:m.proof});
            Keychain.set(item,val);
            res={ok:Keychain.get(item)===val};
          }else{
            const val=Keychain.contains(item)?JSON.parse(Keychain.get(item)):{};
            res=valid(val.key)&&valid(val.proof)?{key:val.key,proof:val.proof}:{};
          }
        }else{
          const {op,base,portfolio,proof,sealed}=m.args||{};
          if(!['read','save'].includes(op)||!valid(proof)||!Number.isSafeInteger(base)||base<0||
            !Number.isSafeInteger(portfolio)||portfolio<1||op==='save'&&
            (typeof sealed!=='string'||sealed.length>524288||!/^c1\.[a-f0-9]{24}\.[A-Za-z0-9+/]+=*$/.test(sealed)))throw Error('invalid');
          const reply=await portalRequest({op,base,portfolio,proof,token:cred.token,...(op==='save'?{sealed}:{})},true);
          ensureLicensed();
          if(secureSession.get()?.token!==cred.token)throw Error('denied');
          if(reply?.error)res={error:['denied','conflict'].includes(reply.error)?reply.error:'unavailable'};
          else if(reply.uid===cred.uid&&reply.device===cred.device&&Number.isSafeInteger(reply.rev))
            res={uid:cred.uid,device:cred.device,rev:reply.rev,sealed:reply.sealed};
          else throw Error('unavailable');
        }
      }
      else if (m.type === 'kvGet') res = kvRead(m.key);
      else if (m.type === 'kvSet') res = kvWrite(m.key, m.value);
      else if (m.type === 'alpacaSet') {
        const id = String(m.id || '').trim(), secret = String(m.secret || '').trim();
        if (!id) { try { Keychain.remove(KC_ID); } catch (e) {} try { Keychain.remove(KC_SECRET); } catch (e) {} store.alpacaKeyId = null; }
        else { Keychain.set(KC_ID, id); if (secret) Keychain.set(KC_SECRET, secret); store.alpacaKeyId = id; }
        store.hasAlpaca = !!alpacaCreds();
        saveStore(store);
        res = { ...store }; delete res.discordLink;
      }
      else res = null;
    } catch (e) { res = { __error: String((e && e.message) || e) }; }
    if (licensed()) await reply(m.id, res);
  };

  let open = true;
  wv.present(true).then(() => { open = false; }, () => { open = false; });
  while (open) {
    let raw = '[]';

    try {
      const state = await withTimeout(wv.evaluateJavaScript(
        'document.hidden ? "hidden" : window.__licensePaused() ? "verify" : __bridgeDrain()'
      ), 2500, 'hidden');
      if (state === 'hidden') { await sleep(500); continue; }
      if (state === 'verify' || Date.now() >= checkAfter) {
        if (await verifyLicense()) {
          await wv.evaluateJavaScript('window.__licenseLock()');
          return;
        }
        await wv.evaluateJavaScript('window.__licenseDeadline('+allowedUntil+')');
      }
      raw = state === 'verify' ? '[]' : state;
    } catch (e) { raw = '[]'; }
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
    if (q.extPrice != null) { anyExt = true; ext += sh * (q.extPrice - q.price); extBase += v; extSession = q.extSession || extSession; }
    rows.push({ symbol: h.symbol, name: q.name, value: v, shares: sh, price: q.price, dayPct: pc ? (q.price - pc) / pc : 0,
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

// ---------- market session from the New York clock (Yahoo's own flags are unreliable at night) ----------
function etClock(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).map(x => [x.type, x.value]));
  return { wd: p.weekday, mins: (+p.hour) * 60 + (+p.minute) };
}
function etSession() {
  const { wd, mins } = etClock();
  if (wd === 'Sat') return 'closed';
  if (wd === 'Sun') return mins >= 20 * 60 ? 'overnight' : 'closed';
  if (mins < 4 * 60) return wd === 'Mon' ? 'overnight' : 'overnight';
  if (mins < 9 * 60 + 30) return 'pre';
  if (mins < 16 * 60) return 'open';
  if (mins < 20 * 60) return 'post';
  return wd === 'Fri' ? 'closed' : 'overnight';
}
const SESSION_LABEL = { pre: 'Pre-Market', post: 'After Hours', overnight: 'Overnight' };
const SESSION_SHORT = { pre: 'Pre-Mkt', post: 'After Hrs', overnight: 'Overnight' };

// pull overnight prices from Alpaca when it's overnight and keys are saved; label every extended price the same way
async function applySession(quotes, symbols) {
  let sess = etSession();
  if (sess === 'overnight' && alpacaCreds() && symbols.length) {
    try {
      const on = await fetchOvernight(symbols);
      for (const [sym, o] of Object.entries(on)) {
        const q = quotes[sym]; if (!q || !o.price) continue;
        q.extPrice = o.price; q.extSession = 'overnight'; q.extTime = o.time;
      }
    } catch (e) { /* keep the after-hours prices */ }
  }
  const anyOvernight = Object.values(quotes).some(q => q.extSession === 'overnight');
  const label = sess === 'overnight' ? (anyOvernight ? 'overnight' : 'post') : sess === 'pre' ? 'pre' : 'post';
  for (const q of Object.values(quotes)) if (q.extPrice != null) q.extSession = label;
  return { sess, ext: label };
}

// ---------- small drawings (Robinhood-style chart, mini charts, 52-week line) ----------
const RH_UP = new Color('#00c805'), RH_DOWN = new Color('#ff5000');
function lineImage(vals, base, w, h, color, opts = {}) {
  const dc = new DrawContext(); dc.size = new Size(w, h); dc.opaque = false; dc.respectScreenScale = true;
  if (vals.length < 2) return dc.getImage();
  let min = Math.min(...vals, base != null ? base : Infinity), max = Math.max(...vals, base != null ? base : -Infinity);
  const want = Math.max((max - min) * (opts.pad || 1.15), Math.abs(max) * (opts.minSpan || 0.0005));
  const mid = (max + min) / 2; min = mid - want / 2; max = mid + want / 2;
  const pr = opts.dot ? 4 : 1.5, X = (i) => pr + (i / (vals.length - 1)) * (w - pr * 2), Y = (v) => pr + (1 - (v - min) / (max - min || 1)) * (h - pr * 2);
  if (base != null) {   // dotted line at yesterday's close
    dc.setFillColor(new Color('#ffffff', 0.3));
    for (let x = 0; x < w; x += 4) dc.fillRect(new Rect(x, Y(base) - 0.5, 1.2, 1.2));
  }
  const path = new Path(); path.addLines(vals.map((v, i) => new Point(X(i), Y(v))));
  dc.addPath(path); dc.setStrokeColor(color); dc.setLineWidth(opts.width || 1.6); dc.strokePath();
  if (opts.dot) {
    const lx = X(vals.length - 1), ly = Y(vals[vals.length - 1]);
    dc.setFillColor(new Color(color.hex, 0.25)); dc.fillEllipse(new Rect(lx - 4, ly - 4, 8, 8));
    dc.setFillColor(color); dc.fillEllipse(new Rect(lx - 2.5, ly - 2.5, 5, 5));
  }
  return dc.getImage();
}
function rangeImage(pos, w, h) {
  const dc = new DrawContext(); dc.size = new Size(w, h); dc.opaque = false; dc.respectScreenScale = true;
  const stops = [[255, 69, 58], [255, 214, 10], [48, 209, 88]], n = 40, bh = 3, y = (h - bh) / 2;
  for (let i = 0; i < n; i++) {
    const f = i / (n - 1), k = f < 0.5 ? 0 : 1, g = f < 0.5 ? f * 2 : (f - 0.5) * 2, a = stops[k], b = stops[k + 1];
    const c = a.map((x, j) => Math.round(x + (b[j] - x) * g));
    dc.setFillColor(new Color('#' + c.map(x => x.toString(16).padStart(2, '0')).join(''), 0.85));
    dc.fillRect(new Rect(3 + i * (w - 6) / n, y, (w - 6) / n + 0.5, bh));
  }
  const x = 3 + Math.max(0, Math.min(1, pos)) * (w - 6);
  dc.setFillColor(new Color('#000000', 0.7)); dc.fillEllipse(new Rect(x - 4, h / 2 - 4, 8, 8));
  dc.setFillColor(Color.white()); dc.fillEllipse(new Rect(x - 3, h / 2 - 3, 6, 6));
  return dc.getImage();
}
const fmtShort = (v) => v >= 100 ? '$' + Math.round(v).toLocaleString('en-US') : '$' + v.toFixed(2);

// today's value of the whole portfolio, minute by minute (both accounts), plus the live point
async function portfolioDay(holdings, quotes) {
  const charts = await Promise.all(holdings.map(h => fetchChart(h.symbol, 'live').catch(() => null)));
  const lines = holdings.map((h, k) => {
    const pts = ((charts[k] && charts[k].points) || []).map(p => ({ t: Math.round(p.t / 60000) * 60000, v: p.v }));
    const q = quotes[h.symbol];
    return { sh: h.shares, pts, i: 0, last: pts.length ? pts[0].v : (q ? (q.prevClose != null ? q.prevClose : q.price) : 0) };
  });
  const all = lines.flatMap(L => L.pts.map(p => p.t)); if (!all.length) return null;
  const t0 = Math.min(...all), t1 = Math.max(...all), out = [];
  for (let t = t0; t <= t1; t += 60000) {
    let v = 0; for (const L of lines) { while (L.i < L.pts.length && L.pts[L.i].t <= t) { L.last = L.pts[L.i].v; L.i++; } v += L.sh * (L.last || 0); }
    out.push(v);
  }
  let live = 0, ok = true;
  for (const h of holdings) { const q = quotes[h.symbol]; if (!q || q.price == null) { ok = false; break; } live += h.shares * (q.extPrice != null ? q.extPrice : q.price); }
  if (ok && live) out.push(live);
  return out;
}

function lockScreenWidget(family, t, title, ext) {
  const w = new ListWidget();
  const short = (v) => v == null ? '—' : (v >= 0 ? '+' : '−') + '$' + Math.abs(v).toLocaleString('en-US', Math.abs(v) >= 1000 ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const live = t.any ? t.value + (t.extGain || 0) : null;
  if (family === 'accessoryInline') {
    const s = t.any ? `${money(live).replace(/\.\d\d$/, '')} ${t.dayGain >= 0 ? '▲' : '▼'} ${short(t.dayGain)}` : 'Midnight Market';
    txt(w, s, 12, { weight: 'semibold' });
    return w;
  }
  if (family === 'accessoryCircular') {
    w.addAccessoryWidgetBackground = true;
    const st = w.addStack(); st.layoutVertically(); st.centerAlignContent();
    const useExt = t.extGain != null && ext === 'overnight';
    const v = useExt ? t.extPct : t.dayPct;
    const top = txt(st, v >= 0 ? '▲' : '▼', 10); top.centerAlignText();
    const mid = txt(st, t.any ? Math.abs(v * 100).toFixed(1) + '%' : '—', 14, { scale: 0.5 }); mid.centerAlignText();
    const lab = txt(st, useExt ? 'NIGHT' : 'TODAY', 7, { weight: 'semibold' }); lab.centerAlignText();
    return w;
  }
  // accessoryRectangular: live total, today, then the current session (switches to Overnight on its own)
  txt(w, t.any ? money(live) : title, 15, { scale: 0.6 });
  txt(w, `Today ${short(t.dayGain)}  ${t.any ? arrowPct(t.dayPct) : ''}`, 11, { weight: 'semibold', scale: 0.6 });
  if (t.extGain != null) txt(w, `${SESSION_SHORT[ext] || 'After Hrs'} ${short(t.extGain)}  ${arrowPct(t.extPct)}`, 11, { weight: 'semibold', scale: 0.6 });
  else if (t.lifeGain != null) txt(w, `All time ${short(t.lifeGain)}`, 11, { weight: 'semibold', scale: 0.6 });
  return w;
}

async function buildWidget() { ensureLicensed();
  const store = loadStore();
  const family = config.widgetFamily || 'large';
  const param = String(args.widgetParameter || '').toLowerCase();
  const only = param.includes('roth') ? 'roth' : param.includes('ind') ? 'individual' : null;
  const raw = only ? store.accounts[only] : [...store.accounts.individual, ...store.accounts.roth];
  const holdings = mergeBySymbol(raw);
  const on = (k) => store[k] !== false;   // same Appearance switches as the app

  const quotes = {};
  const alertSyms = (store.alerts || []).filter(a => a.active).map(a => a.symbol);
  const fetchSyms = [...new Set([...holdings.map(h => h.symbol), ...alertSyms])];
  if (fetchSyms.length) {
    for (const r of await fetchQuotes(fetchSyms)) if (r.ok) quotes[r.symbol] = r.data;
  }
  const { sess, ext } = await applySession(quotes, holdings.map(h => h.symbol));
  checkAlertsBackground(store, quotes);
  const t = computeTotals(holdings, quotes);
  if (!only && t.any && holdings.every(h=>quotes[h.symbol]?.price>0&&(!quotes[h.symbol].currency||quotes[h.symbol].currency==='USD')) &&
      (sess!=='overnight'||holdings.some(h=>quotes[h.symbol]?.extSession==='overnight'&&Date.now()-quotes[h.symbol].extTime<3600e3))) {   // add a sample to the app's 1H chart, so it keeps filling in while the app is closed
    try {
      const key = mergeBySymbol([...store.accounts.individual, ...store.accounts.roth]).map(h => h.symbol + ':' + h.shares).join(',');
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(Date.now() + 4 * 3600e3));
      const j = kvRead('pc-samples');
      const list = j && typeof j.key==='string' && j.key.split(',').sort().join(',')===key.split(',').sort().join(',')&&Array.isArray(j.s)
        ? j.s.filter(p=>p?.t>=Date.now()-864e5&&p.t<=Date.now()&&p.v>0) : [];
      list.push({ t: Date.now(), v: t.value + (t.extGain || 0) });
      kvWrite('pc-samples', { key, day, s: list.slice(-4000) });
    } catch (e) {}
  }
  // ask iOS to refresh as often as it allows while anything is trading (iOS decides the real timing)
  const busy = sess !== 'closed';
  if (family.startsWith('accessory')) {
    const lw = lockScreenWidget(family, t, only ? ACCT_LABEL[only] : 'Portfolio', ext);
    lw.refreshAfterDate = new Date(Date.now() + (busy ? 1 : 15) * 60 * 1000);
    return lw;
  }

  const w = new ListWidget();
  w.backgroundColor = new Color(store.theme === 'default' ? '#18181b' : '#000000');
  w.refreshAfterDate = new Date(Date.now() + (busy ? 1 : 15) * 60 * 1000);
  w.setPadding(14, 15, 12, 15);

  const title = only ? ACCT_LABEL[only] : store.portfolioName || 'Total Portfolio';
  const statusText = { open: 'Open', pre: 'Pre-Market', post: 'After Hours', overnight: ext === 'overnight' ? 'Overnight' : 'Closed', closed: 'Closed' }[sess];
  const statusColor = sess === 'open' ? C.green : (statusText === 'Closed' ? C.muted : C.ext);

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

  txt(w, t.any ? money(t.value+(t.extGain||0)) : '…', family === 'small' ? 22 : family === 'medium' ? 24 : 30, { scale: 0.5 });
  if (t.any && holdings.every(h=>quotes[h.symbol]?.price>0)) {
    const close=holdings.reduce((sum,h)=>{
      const q=quotes[h.symbol];
      return sum+h.shares*(q.session==='open' ? q.prevClose : q.price);
    },0);
    txt(w,'Last close  '+money(close),family==='small'?9:10,{color:C.muted,scale:.65});
  }

  const sz = family === 'large' ? { lbl: 9, amt: 15, pct: 11 } : { lbl: 8, amt: 12, pct: 10 };
  const hasExt = t.extGain != null;
  const extLabel = SESSION_LABEL[ext] || 'After Hours';

  if (family === 'small') {
    w.addSpacer(4);
    const line = (label, amt, pct, lc) => {
      txt(w, label.toUpperCase(), 8, { color: lc || C.label });
      const r = w.addStack(); r.centerAlignContent(); r.spacing = 4;
      txt(r, signed(amt), 12, { color: tone(amt) });
      txt(r, arrowPct(pct), 9, { color: tone(pct), weight: 'semibold' });
    };
    line('Today', t.dayGain, t.dayPct);
    if (hasExt) line(extLabel, t.extGain, t.extPct, C.ext);
    else if (t.lifeGain != null) line('All Time', t.lifeGain, t.lifePct);
    w.addSpacer();
    return w;
  }

  // medium + large: stat blocks in a row
  w.addSpacer(family === 'large' ? 8 : 4);
  const stats = w.addStack(); stats.spacing = family === 'large' ? 14 : 10;
  statBlock(stats, 'Today', t.dayGain, t.dayPct, null, sz);
  if (t.lifeGain != null) statBlock(stats, 'All Time', t.lifeGain, t.lifePct, null, sz);
  if (hasExt) statBlock(stats, extLabel, t.extGain, t.extPct, C.ext, sz);

  // Robinhood-style portfolio chart (1D, both accounts)
  // chart fills the widget: content width is the widget width minus padding (bigger phones have bigger widgets)
  let sw = 390; try { sw = Device.screenSize().width; } catch (e) {}
  const W = (sw >= 428 ? 364 : sw >= 390 ? 338 : 329) - 30;
  if (on('showPChart')) {
    const series = await portfolioDay(holdings, quotes).catch(() => null);
    if (series && series.length > 2) {
      const base = holdings.reduce((sum, h) => { const q = quotes[h.symbol]; return sum + (q ? h.shares * (q.prevClose != null ? q.prevClose : q.price) : 0); }, 0);
      const up = series[series.length - 1] >= base;
      w.addSpacer(family === 'large' ? 8 : 4);
      const img = w.addImage(lineImage(series, base, W, family === 'large' ? 46 : 30, up ? RH_UP : RH_DOWN, { dot: true, width: 1.8, minSpan: 0.008, pad: 1.35 }));
      img.imageSize = new Size(W, family === 'large' ? 46 : 30);
    }
  }
  if (family === 'medium') { w.addSpacer(); return w; }

  // large: holdings list with the same pieces as the app
  w.addSpacer(8);
  const showExtLine = on('showExt') && t.rows.some(r => r.extPrice != null);
  let maxRows = 7 - (on('showPChart') ? 2 : 0) - (on('show52') ? 1 : 0) - (showExtLine ? 1 : 0) - (on('showValues') ? 1 : 0);
  maxRows = Math.max(3, maxRows);
  for (const r of t.rows.slice(0, maxRows)) {
    const q = quotes[r.symbol];
    const row = w.addStack(); row.centerAlignContent();
    const left = row.addStack(); left.layoutVertically(); left.spacing = 1;
    txt(left, r.symbol, 13);
    if (on('showValues')) txt(left, `${money(r.value)} · ${+(r.shares || 0).toFixed(4)} sh`, 9, { color: C.label, weight: 'semibold' });
    if (on('show52') && q && q.wkLow != null && q.wkHigh > q.wkLow) {
      const lo = Math.min(q.wkLow, q.price), hi = Math.max(q.wkHigh, q.price);
      const rr = left.addStack(); rr.centerAlignContent(); rr.spacing = 3;
      txt(rr, fmtShort(lo), 8, { color: C.muted, weight: 'semibold' });
      const im = rr.addImage(rangeImage((q.price - lo) / (hi - lo), 56, 10)); im.imageSize = new Size(56, 10);
      txt(rr, fmtShort(hi), 8, { color: C.muted, weight: 'semibold' });
    }
    if (showExtLine && r.extPrice != null) txt(left, `${SESSION_SHORT[ext] || 'After Hrs'} ${money(r.extPrice)}  ${signedPct(r.extPct)}`, 9, { color: C.ext, weight: 'semibold' });
    row.addSpacer();
    if (on('showSpark') && q && q.spark && q.spark.length > 1) {
      const up = q.price >= (q.prevClose != null ? q.prevClose : q.spark[0]);
      const sp = row.addImage(lineImage(q.spark, q.prevClose, 54, 22, up ? C.green : C.red, { minSpan: 0.004 })); sp.imageSize = new Size(54, 22);
      row.addSpacer(8);
    }
    const right = row.addStack(); right.layoutVertically();
    const p = txt(right, money(r.price), 13, { weight: 'semibold' }); p.rightAlignText();
    const d = txt(right, signedPct(r.dayPct), 11, { color: tone(r.dayPct), weight: 'semibold' }); d.rightAlignText();
    w.addSpacer(5);
  }
  w.addSpacer();
  const df = new DateFormatter(); df.useShortTimeStyle(); df.useNoDateStyle();
  const foot = txt(w, 'Updated ' + df.string(new Date()), 9, { color: C.muted, weight: 'regular' });
  foot.rightAlignText();
  return w;
}


module.exports = async function main() {
  const access = await openLicense();
  if (config.runsInWidget) {
    let screen;
    if (access) {
      try { screen = await buildWidget(); }
      catch (e) { if (licensed()) throw e; }
    }
    Script.setWidget(screen && licensed() ? screen : lockedWidget());
  } else if (access) {
    await runApp();
  }
  Script.complete();
};
module.exports.VERSION = VERSION;
