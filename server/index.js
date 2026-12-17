// Midnight Market Discord bot, running on its own server (Railway) so it stays online when the owner's PC is off.
// It runs the same bot code as the widget (src/bot.js). The owner's widget hands its saved bot state over the first time,
// keeps sending the owner's tickers, and stops running its own copy while this one is healthy.
//
// Environment:
//   DISCORD_TOKEN  the bot token (required)
//   STATE_DIR      where the bot keeps its memory (a Railway volume, default /data)
//   PORT           set by Railway
//   ALPACA_KEY_ID / ALPACA_SECRET   optional; otherwise the widget sends them with the hand-over
//   GITHUB_TOKEN   optional; lets the bot open a GitHub issue for each approved suggestion and close it when it ships
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TOKEN = (process.env.DISCORD_TOKEN || '').trim();
const DIR = process.env.STATE_DIR || '/data';
const PORT = +process.env.PORT || 8080;
const FILE = path.join(DIR, 'state.json');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
if (!TOKEN) { console.error('DISCORD_TOKEN is not set'); }
fs.mkdirSync(DIR, { recursive: true });

// the widget proves it's the owner's by knowing the bot token (it never sends the token itself)
const KEY = crypto.createHash('sha256').update('mm-cloud:' + TOKEN).digest('hex').slice(0, 40);

// ---------- saved state ----------
let S = { botState: null, alpaca: null, ownerTickers: null, importedAt: null };
try { S = { ...S, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch {}
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { fs.writeFileSync(FILE + '.tmp', JSON.stringify(S)); fs.renameSync(FILE + '.tmp', FILE); } catch (e) { console.error('save failed', e.message); }
  }, 1500);
}
process.on('SIGTERM', () => { try { fs.writeFileSync(FILE, JSON.stringify(S)); } catch {} process.exit(0); });

// ---------- prices (Yahoo, same as the widget) ----------
async function yahoo(sym, qs) {
  let last;
  for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
    try {
      const r = await fetch(`https://${host}/v8/finance/chart/${encodeURIComponent(sym)}?${qs}&_=${Date.now()}`, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
      const j = await r.json().catch(() => null);
      const res = j && j.chart && j.chart.result && j.chart.result[0];
      if (!res) throw new Error((j && j.chart && j.chart.error && j.chart.error.description) || 'HTTP ' + r.status);
      return res;
    } catch (e) { last = e; }
  }
  throw last;
}
const qCache = new Map();
async function getQuote(sym) {
  const c = qCache.get(sym); if (c && Date.now() - c.at < 30000) return c.q;
  const res = await yahoo(sym, 'range=1d&interval=1m&includePrePost=true');
  const m = res.meta || {}, ts = res.timestamp || [], cl = (res.indicators && res.indicators.quote && res.indicators.quote[0].close) || [];
  const reg = m.currentTradingPeriod && m.currentTradingPeriod.regular;
  let lastIdx = -1; for (let i = 0; i < ts.length; i++) if (cl[i] != null) lastIdx = i;
  const price = m.regularMarketPrice, prevClose = m.chartPreviousClose ?? m.previousClose ?? price;
  let extPrice = null;
  if (reg && lastIdx >= 0 && (ts[lastIdx] >= reg.end || ts[lastIdx] < reg.start)) extPrice = cl[lastIdx];
  const q = { symbol: sym.toUpperCase(), name: m.longName || m.shortName || sym.toUpperCase(), price, prevClose, extPrice,
    wkLow: m.fiftyTwoWeekLow ?? null, wkHigh: m.fiftyTwoWeekHigh ?? null, currency: m.currency || 'USD' };
  qCache.set(sym, { at: Date.now(), q }); if (qCache.size > 500) qCache.delete(qCache.keys().next().value);
  return q;
}
const RANGES = { live: ['1d', '1m'], week: ['5d', '5m'], pm1: ['1mo', '60m'], pm3: ['3mo', '60m'], py1: ['1y', '1d'], py5: ['5y', '1d'],
  '1d': ['1d', '5m'], '5d': ['5d', '15m'], '1mo': ['1mo', '1d'], '3mo': ['3mo', '1d'], '6mo': ['6mo', '1d'], '1y': ['1y', '1d'], '5y': ['5y', '1wk'], ytd: ['ytd', '1d'] };
async function getChart(sym, range) {
  const [rg, iv] = RANGES[range] || RANGES['1mo'];
  const res = await yahoo(sym, `range=${rg}&interval=${iv}&includePrePost=${rg === '1d' || rg === '5d'}`);
  const ts = res.timestamp || [], cl = (res.indicators && res.indicators.quote && res.indicators.quote[0].close) || [];
  const points = []; for (let i = 0; i < ts.length; i++) if (cl[i] != null) points.push({ t: ts[i] * 1000, v: cl[i] });
  return { points, prevClose: (res.meta || {}).chartPreviousClose ?? null };
}

// ---------- chart cards (HTML -> PNG with headless Chromium) ----------
let browser = null;
async function renderPng(html, w, h) {
  try {
    if (!browser || !browser.connected) {
      const puppeteer = require('puppeteer-core');
      browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/usr/bin/chromium', headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] });
    }
    const page = await browser.newPage();
    try {
      await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
      await page.setContent(html, { waitUntil: 'load', timeout: 15000 });
      return Buffer.from(await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: w, height: h } }));
    } finally { await page.close().catch(() => {}); }
  } catch (e) { console.error('card', e.message); return null; }
}

// ---------- the bot ----------
let bot = null, lastStatus = { state: 'waiting for the widget hand-over' };
function writeStatus(st) {
  lastStatus = { ...st, at: new Date().toISOString() };
  try { fs.writeFileSync(path.join(DIR, 'bot-status.json'), JSON.stringify(lastStatus, null, 2)); } catch {}
}
function startBot() {
  if (bot) { try { bot.stop(); } catch {} bot = null; }
  if (!TOKEN || !S.botState) return;
  bot = require('../src/bot.js').createBot({
    token: TOKEN,
    getAlpaca: () => (process.env.ALPACA_KEY_ID && process.env.ALPACA_SECRET) ? { id: process.env.ALPACA_KEY_ID, secret: process.env.ALPACA_SECRET } : S.alpaca,
    getOwnTickers: () => S.ownerTickers,
    getQuote, getChart, renderPng,
    githubToken: (process.env.GITHUB_TOKEN || '').trim() || null,
    dataDir: DIR,
    state: S.botState,
    save,
    log: (...a) => console.log(...a),
    onStatus: writeStatus
  });
  console.log('bot started');
}

// ---------- small web server: health check + the widget hand-over ----------
const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
const readBody = (req) => new Promise((ok, bad) => { let b = ''; req.on('data', c => { b += c; if (b.length > 20e6) req.destroy(); }); req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { bad(e); } }); });
const discordLogin = require('./discord-login.cjs').create(process.env, DIR);
http.createServer(async (req, res) => {
  if (req.url === '/desktop/discord') return discordLogin(req,res);
  const u = new URL(req.url, 'http://x');
  const authed = u.searchParams.get('key') === KEY || req.headers['x-mm-key'] === KEY;
  try {
    if (u.pathname === '/health' || u.pathname === '/') return json(res, 200, { ok: true, bot: lastStatus.state, hasState: !!S.botState, importedAt: S.importedAt });
    if (!authed) return json(res, 403, { error: 'wrong key' });
    if (req.method === 'POST' && u.pathname === '/import') {
      if (S.botState && u.searchParams.get('force') !== '1') return json(res, 409, { error: 'already has state' });
      const b = await readBody(req);
      if (!b.botState || typeof b.botState !== 'object') return json(res, 400, { error: 'no botState' });
      S.botState = b.botState; S.alpaca = b.alpaca || S.alpaca; S.ownerTickers = b.ownerTickers || S.ownerTickers; S.importedAt = new Date().toISOString();
      fs.writeFileSync(FILE, JSON.stringify(S));
      startBot();
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && u.pathname === '/owner') {   // the owner's widget keeps the owner's tickers (and Alpaca keys) current
      const b = await readBody(req);
      if (Array.isArray(b.tickers)) S.ownerTickers = b.tickers.map(String).slice(0, 300);
      if (b.alpaca && b.alpaca.id && b.alpaca.secret) S.alpaca = b.alpaca;
      save(); if (bot) bot.syncOwner();
      return json(res, 200, { ok: true });
    }
    if (u.pathname === '/status') return json(res, 200, lastStatus);
    if (u.pathname === '/requests') { try { return json(res, 200, JSON.parse(fs.readFileSync(path.join(DIR, 'feature-requests.json'), 'utf8'))); } catch { return json(res, 200, { requests: [] }); } }
    if (req.method === 'POST' && u.pathname === '/builds') { fs.writeFileSync(path.join(DIR, 'feature-builds.json'), JSON.stringify(await readBody(req), null, 2)); return json(res, 200, { ok: true }); }
    return json(res, 404, { error: 'not found' });
  } catch (e) { return json(res, 500, { error: e.message }); }
}).listen(PORT, () => console.log('listening on', PORT));

startBot();
