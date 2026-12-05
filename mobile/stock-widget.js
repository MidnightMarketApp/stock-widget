// STOCK_WIDGET_MAIN — Stock Widget for iPhone (runs in the Scriptable app)
// Built automatically; edit mobile/core.js in the project, not this file.
const VERSION = 3;
const HTML = "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"UTF-8\">\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover\">\n  <title>Stock Widget</title>\n  <style>\n:root {\n  --bg: rgba(24, 24, 27, 0.94);\n  --bg-row-hover: rgba(255, 255, 255, 0.05);\n  --line: rgba(255, 255, 255, 0.08);\n  --text: #f5f5f7;\n  --muted: #8e8e93;\n  --label: #b4b4bb;\n  --green: #30d158;\n  --red: #ff453a;\n  --accent: #0a84ff;\n  --ext: #bf8cff;\n  --radius: 22px;\n}\n\n* { box-sizing: border-box; }\nhtml, body {\n  margin: 0; height: 100%;\n  background: transparent;\n  overflow: hidden;\n  font-family: \"SF Pro Display\", \"Segoe UI Variable Display\", \"Segoe UI\", system-ui, sans-serif;\n  color: var(--text);\n  user-select: none;\n  -webkit-font-smoothing: antialiased;\n}\nbutton { font: inherit; color: inherit; cursor: pointer; }\n\n.widget {\n  position: absolute; inset: 0;\n  background: var(--bg);\n  border-radius: var(--radius);\n  border: 1px solid rgba(255, 255, 255, 0.10);\n  overflow: hidden;\n  display: flex; flex-direction: column;\n}\n\n/* OLED theme: true black, borderless, blends into a black wallpaper */\n.widget.theme-oled {\n  --bg: #000;\n  --bg-row-hover: rgba(255, 255, 255, 0.05);\n  --line: rgba(255, 255, 255, 0.07);\n  --muted: #8a8a90;\n  --label: #a8a8ae;\n  border-color: transparent;\n}\n.theme-oled .ed-row input, .theme-oled .set-row select, .theme-oled .seg, .theme-oled .tabs { background: #141414; }\n.theme-oled .set-row select option { background: #141414; }\n\n.face { display: flex; flex-direction: column; height: 100%; min-height: 0; }\n.face[hidden] { display: none; }\n\n.drag { -webkit-app-region: drag; }\n.no-drag, button, input, select { -webkit-app-region: no-drag; }\n.locked .drag { -webkit-app-region: no-drag; }\n\n/* ---------- resize handles ---------- */\n.rz { position: fixed; z-index: 50; -webkit-app-region: no-drag; }\n.rz-n, .rz-s { left: 14px; right: 14px; height: 6px; cursor: ns-resize; }\n.rz-e, .rz-w { top: 14px; bottom: 14px; width: 6px; cursor: ew-resize; }\n.rz-n { top: 0; } .rz-s { bottom: 0; } .rz-e { right: 0; } .rz-w { left: 0; }\n.rz-ne, .rz-nw, .rz-se, .rz-sw { width: 16px; height: 16px; }\n.rz-ne { top: 0; right: 0; cursor: nesw-resize; } .rz-sw { bottom: 0; left: 0; cursor: nesw-resize; }\n.rz-nw { top: 0; left: 0; cursor: nwse-resize; } .rz-se { bottom: 0; right: 0; cursor: nwse-resize; }\n.locked-size .rz { display: none; }\n.size-tip {\n  position: fixed; left: 50%; top: 50%; transform: translate(-50%, -50%); z-index: 60;\n  background: rgba(0,0,0,.85); border: 1px solid rgba(255,255,255,.2); color: #fff;\n  font-size: 13px; font-weight: 600; padding: 6px 12px; border-radius: 8px;\n  font-variant-numeric: tabular-nums; pointer-events: none;\n}\n.size-tip[hidden] { display: none; }\n\n/* ---------- header ---------- */\n.hdr { padding: 14px 16px 12px; }\n.hdr-row { display: flex; align-items: center; gap: 8px; }\n.title { font-size: 13px; font-weight: 700; color: var(--label); letter-spacing: .2px; }\n.status { margin-left: auto; font-size: 11.5px; font-weight: 600; color: var(--muted); display: flex; align-items: center; gap: 5px; white-space: nowrap; }\n.status .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--muted); display: inline-block; }\n.status.open { color: var(--green); }\n.status.open .dot { background: var(--green); animation: pulse 2s infinite; }\n.status.pre, .status.post { color: var(--ext); }\n.status.pre .dot, .status.post .dot { background: var(--ext); animation: pulse 2s infinite; }\n.status.err { color: var(--red); }\n.status.err .dot { background: var(--red); }\n@keyframes pulse { 0%,100% { opacity: 1 } 50% { opacity: .35 } }\n\n.icon-btn {\n  background: none; border: none; color: var(--muted);\n  font-size: 18px; line-height: 1; padding: 0 2px; border-radius: 6px;\n}\n.icon-btn:hover { color: var(--text); background: rgba(255,255,255,.08); }\n\n.total {\n  font-size: 32px; font-weight: 700; margin-top: 4px; letter-spacing: -.5px;\n  font-variant-numeric: tabular-nums; white-space: nowrap;\n}\n\n/* stat blocks: label / big dollar amount / percent with arrow */\n.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); gap: 8px; margin-top: 10px; }\n.stat {\n  display: flex; flex-direction: column; gap: 1px;\n  background: rgba(255,255,255,.06); border-radius: 10px; padding: 7px 10px;\n  min-width: 0;\n}\n.theme-oled .stat { background: #111; }\n.stat[hidden] { display: none; }\n.stat .lbl { font-size: 11px; font-weight: 700; letter-spacing: .6px; text-transform: uppercase; color: var(--label); }\n.stat .amt { font-size: 17px; font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; color: var(--text); }\n.stat .pct { font-size: 12.5px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; color: var(--muted); }\n.stat .amt.up, .stat .pct.up { color: var(--green); }\n.stat .amt.down, .stat .pct.down { color: var(--red); }\n.stat .hint { font-size: 11.5px; color: var(--muted); font-weight: 500; }\n#statExt .lbl { color: var(--ext); }\n\n.up { color: var(--green); }\n.down { color: var(--red); }\n\n/* ---------- list ---------- */\n.list-wrap { flex: 1; min-height: 0; overflow-y: auto; border-top: 1px solid var(--line); }\n.list-wrap::-webkit-scrollbar { width: 6px; }\n.list-wrap::-webkit-scrollbar-thumb { background: rgba(255,255,255,.15); border-radius: 3px; }\n.list-cap {\n  position: sticky; top: 0; z-index: 2;\n  display: flex; justify-content: space-between; align-items: center;\n  padding: 6px 16px; font-size: 11px; font-weight: 600; color: var(--label);\n  background: var(--bg); border-bottom: 1px solid var(--line);\n}\n.list-cap b { color: var(--text); font-weight: 700; }\n#holdCount { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-right: 8px; }\n.mode { cursor: pointer; padding: 1px 6px; border-radius: 5px; background: rgba(255,255,255,.07); }\n.mode:hover { color: var(--text); background: rgba(255,255,255,.12); }\n\n.row {\n  display: grid;\n  grid-template-columns: minmax(0, 1fr) 64px 96px;\n  align-items: center; column-gap: 10px;\n  padding: 8px 16px;\n  border-bottom: 1px solid var(--line);\n}\n.row:last-child { border-bottom: none; }\n.row:hover { background: var(--bg-row-hover); }\n.sym { font-size: 15px; font-weight: 700; letter-spacing: .2px; }\n.sub { font-size: 11px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n.left { min-width: 0; }\n.spark { width: 64px; height: 28px; }\n.right { text-align: right; }\n.price { font-size: 14px; font-weight: 600; font-variant-numeric: tabular-nums; border-radius: 4px; padding: 0 2px; transition: background .6s; }\n.price.flash-up { background: rgba(48, 209, 88, .35); transition: none; }\n.price.flash-down { background: rgba(255, 69, 58, .35); transition: none; }\n\n/* change: plain colored text, no box */\n.badge {\n  display: inline-block; margin-top: 3px;\n  padding: 0; border: none; background: none;\n  font-size: 13px; font-weight: 600; text-align: right;\n  font-variant-numeric: tabular-nums; color: var(--muted);\n}\n.badge:hover { text-decoration: underline; text-underline-offset: 2px; }\n.badge.up { color: var(--green); }\n.badge.down { color: var(--red); }\n.row.err .price { color: var(--red); font-size: 12px; }\n\n/* extended-hours line under a row */\n.ext {\n  grid-column: 1 / -1;\n  display: flex; justify-content: flex-end; align-items: baseline; gap: 8px;\n  margin-top: 4px; font-size: 11.5px; font-variant-numeric: tabular-nums; color: var(--muted);\n}\n.ext .ext-lbl { margin-right: auto; color: var(--ext); font-weight: 600; }\n.ext .ext-px { color: var(--text); font-weight: 600; }\n.ext .ext-px.flash-up { color: var(--green); }\n.ext .ext-px.flash-down { color: var(--red); }\n\n.empty { padding: 24px 20px; text-align: center; color: var(--muted); font-size: 13px; }\n\n/* ---------- footer + account tabs ---------- */\n.ftr {\n  display: flex; align-items: center; gap: 10px;\n  padding: 8px 12px 10px; border-top: 1px solid var(--line);\n}\n.updated { margin-left: auto; font-size: 10.5px; color: var(--muted); white-space: nowrap; }\n.tabs { display: flex; background: rgba(255,255,255,.07); border-radius: 9px; padding: 2px; flex-shrink: 0; }\n.tabs button {\n  background: none; border: none; padding: 4px 12px; border-radius: 7px;\n  font-size: 12px; font-weight: 600; color: var(--muted); white-space: nowrap;\n}\n.tabs button.on { background: rgba(255,255,255,.18); color: var(--text); }\n.tabs button:hover:not(.on) { color: var(--text); }\n.ed-tabs { margin-top: 10px; align-self: flex-start; display: inline-flex; }\n\n/* ---------- compact layout (narrow or short widget) ---------- */\n.compact .list-wrap { display: none; }\n.compact .hdr { flex: 1; min-height: 0; overflow: hidden; display: flex; flex-direction: column; padding: 12px 14px 6px; }\n.compact .total { font-size: 24px; }\n.compact .stats { grid-template-columns: 1fr; gap: 3px; margin-top: 6px; }\n.compact .stat { background: none !important; padding: 0; flex-direction: row; flex-wrap: wrap; align-items: baseline; column-gap: 6px; }\n.compact .stat .lbl { width: 100%; font-size: 10px; }\n.compact .stat .amt { font-size: 14px; }\n.compact .stat .pct { font-size: 11.5px; }\n.compact.short #statExt { display: none; }\n.compact #statusText { display: none; }\n.compact .ftr { padding: 6px 8px 8px; flex-shrink: 0; }\n.compact .updated { display: none; }\n.compact .tabs { width: 100%; }\n.compact .tabs button { flex: 1; padding: 3px 4px; font-size: 11px; }\n.tiny .stat .pct { display: none; }\n\n/* ---------- editor ---------- */\n.back .hdr { border-bottom: 1px solid var(--line); display: flex; flex-direction: column; }\n.editor { flex: 1; overflow-y: auto; padding: 10px 16px 14px; user-select: text; }\n.ed-head, .ed-row { display: grid; grid-template-columns: 78px 78px 1fr 22px; gap: 6px; align-items: center; }\n.ed-head { font-size: 10.5px; color: var(--label); margin-bottom: 4px; }\n.ed-row { margin-bottom: 6px; }\n.ed-row input {\n  width: 100%; background: rgba(255,255,255,.07); border: 1px solid transparent;\n  border-radius: 7px; color: var(--text); padding: 6px 7px; font: inherit; font-size: 13px;\n  outline: none; font-variant-numeric: tabular-nums;\n}\n.ed-row input:focus { border-color: var(--accent); }\n.ed-row input.bad { border-color: var(--red); }\n.ed-row .sym-in { text-transform: uppercase; font-weight: 600; }\n.del { background: none; border: none; color: var(--muted); font-size: 16px; padding: 0; }\n.del:hover { color: var(--red); }\n\n.ed-actions { display: flex; justify-content: space-between; }\n.link-btn { background: none; border: none; color: var(--accent); padding: 4px 0; font-size: 13px; }\n.pill-btn {\n  margin-left: auto; background: var(--accent); border: none; color: #fff;\n  border-radius: 999px; padding: 4px 14px; font-size: 12px; font-weight: 600;\n}\n.ed-msg { font-size: 11.5px; color: var(--red); min-height: 14px; margin: 4px 0 8px; }\n.ed-msg.ok { color: var(--green); }\n\n.settings { border-top: 1px solid var(--line); padding-top: 8px; }\n.set-row { display: flex; justify-content: space-between; align-items: center; font-size: 13px; padding: 6px 0; }\n.set-row select {\n  background: rgba(255,255,255,.07); color: var(--text); border: none; border-radius: 6px; padding: 3px 6px; font: inherit; font-size: 12px;\n}\n.set-row select option { background: #2c2c2e; }\n.set-row input[type=checkbox] { width: 16px; height: 16px; accent-color: var(--green); }\n.seg { display: flex; background: rgba(255,255,255,.07); border-radius: 7px; padding: 2px; }\n.seg button { background: none; border: none; padding: 2px 12px; border-radius: 5px; font-size: 12px; color: var(--muted); }\n.seg button.on { background: rgba(255,255,255,.18); color: var(--text); }\n.fine { font-size: 10.5px; color: var(--muted); margin: 10px 0 0; line-height: 1.45; }\n\n/* iPhone overrides on top of the desktop styles */\nhtml.mobile, html.mobile body { background: #000; }\nhtml.mobile .widget { border-radius: 0; border: none; }\nhtml.mobile .drag, html.mobile .no-drag { -webkit-app-region: none; }\nhtml.mobile .rz { display: none; }\nhtml.mobile .hdr { padding: max(16px, env(safe-area-inset-top)) 18px 12px; }\nhtml.mobile .total { font-size: 40px; }\nhtml.mobile .stat .amt { font-size: 18px; }\nhtml.mobile .icon-btn { font-size: 24px; padding: 4px 8px; }\nhtml.mobile .row { padding: 11px 18px; grid-template-columns: minmax(0, 1fr) 72px 104px; }\nhtml.mobile .spark { width: 72px; height: 30px; }\nhtml.mobile .sym { font-size: 17px; }\nhtml.mobile .sub { font-size: 12px; }\nhtml.mobile .price { font-size: 16px; }\nhtml.mobile .badge { font-size: 15px; }\nhtml.mobile .ext { font-size: 12.5px; }\nhtml.mobile .list-cap { padding: 8px 18px; font-size: 12px; }\nhtml.mobile .ftr { padding: 10px 14px max(12px, env(safe-area-inset-bottom)); }\nhtml.mobile .tabs button { padding: 8px 20px; font-size: 14px; }\n/* editor */\nhtml.mobile .editor { padding: 12px 18px 24px; }\nhtml.mobile .ed-head, html.mobile .ed-row { grid-template-columns: 1fr 1fr 1.4fr 28px; }\nhtml.mobile .ed-row input { font-size: 16px; padding: 9px 8px; }   /* 16px stops iOS zooming in */\nhtml.mobile .pill-btn { font-size: 15px; padding: 7px 18px; }\nhtml.mobile .link-btn { font-size: 15px; padding: 8px 0; }\nhtml.mobile .set-row { font-size: 15px; padding: 9px 0; }\nhtml.mobile .set-row:has(#setTop), html.mobile .set-row:has(#setLock), html.mobile .set-row:has(#setLogin) { display: none; }\nhtml.mobile .fine { display: none; }\n\n</style>\n</head>\n<body>\n  <div id=\"widget\" class=\"widget\">\n\n    <!-- FRONT: the widget -->\n    <section id=\"front\" class=\"face\">\n      <header class=\"hdr drag\">\n        <div class=\"hdr-row\">\n          <span id=\"acctTitle\" class=\"title\">Individual</span>\n          <span id=\"status\" class=\"status\"><i class=\"dot\"></i><span id=\"statusText\">Loading\u2026</span></span>\n          <button id=\"menuBtn\" class=\"icon-btn no-drag\" title=\"Menu\">&#8943;</button>\n        </div>\n        <div id=\"total\" class=\"total\">\u2014</div>\n        <div class=\"stats\">\n          <div class=\"stat\" id=\"statDay\">\n            <span class=\"lbl\">Today</span>\n            <span class=\"amt\">\u2014</span>\n            <span class=\"pct\"></span>\n          </div>\n          <div class=\"stat\" id=\"statLife\">\n            <span class=\"lbl\">All Time</span>\n            <span class=\"amt\">\u2014</span>\n            <span class=\"pct\"></span>\n          </div>\n          <div class=\"stat\" id=\"statExt\" hidden>\n            <span class=\"lbl\">After Hours</span>\n            <span class=\"amt\">\u2014</span>\n            <span class=\"pct\"></span>\n          </div>\n        </div>\n      </header>\n\n      <div id=\"listWrap\" class=\"list-wrap\">\n        <div class=\"list-cap\"><span id=\"holdCount\">Holdings</span><span id=\"modeLbl\" class=\"mode no-drag\" title=\"Change what the colored badges show\">Today % \u21c5</span></div>\n        <div id=\"list\" class=\"list\"></div>\n        <div id=\"empty\" class=\"empty\" hidden>\n          <p id=\"emptyText\">Add the stocks in this account to see live prices and your gains.</p>\n          <button id=\"emptyAdd\" class=\"pill-btn no-drag\">Add Stocks</button>\n        </div>\n      </div>\n\n      <footer class=\"ftr drag\">\n        <div class=\"tabs no-drag\" id=\"tabs\">\n          <button data-acct=\"individual\">Individual</button>\n          <button data-acct=\"roth\">Roth IRA</button>\n        </div>\n        <span id=\"updated\" class=\"updated\">\u2014</span>\n      </footer>\n    </section>\n\n    <!-- BACK: editor -->\n    <section id=\"back\" class=\"face back\" hidden>\n      <header class=\"hdr drag\">\n        <div class=\"hdr-row\">\n          <span class=\"title\">Edit Holdings</span>\n          <button id=\"doneBtn\" class=\"pill-btn no-drag\">Done</button>\n        </div>\n        <div class=\"tabs ed-tabs no-drag\" id=\"edTabs\">\n          <button data-acct=\"individual\">Individual</button>\n          <button data-acct=\"roth\">Roth IRA</button>\n        </div>\n      </header>\n\n      <div class=\"editor no-drag\">\n        <div class=\"ed-head\"><span>Ticker</span><span>Shares</span><span>Avg cost / share</span><span></span></div>\n        <div id=\"edRows\"></div>\n        <div class=\"ed-actions\">\n          <button id=\"addRow\" class=\"link-btn\">+ Add stock</button>\n          <button id=\"importFid\" class=\"link-btn\" title=\"Fidelity.com \u2192 Positions \u2192 Download (CSV)\">\u2913 Import from Fidelity CSV</button>\n        </div>\n        <p id=\"edMsg\" class=\"ed-msg\"></p>\n\n        <div class=\"settings\">\n          <label class=\"set-row\">Refresh every\n            <select id=\"setRefresh\">\n              <option value=\"2\">2 sec</option><option value=\"5\">5 sec</option>\n              <option value=\"10\">10 sec</option><option value=\"15\">15 sec</option>\n              <option value=\"30\">30 sec</option><option value=\"60\">60 sec</option>\n            </select>\n          </label>\n          <div class=\"set-row\">Theme\n            <div class=\"seg\" id=\"setTheme\">\n              <button data-theme=\"default\">Default</button><button data-theme=\"oled\">OLED Black</button>\n            </div>\n          </div>\n          <label class=\"set-row\">Keep on top <input type=\"checkbox\" id=\"setTop\"></label>\n          <label class=\"set-row\">Lock position &amp; size <input type=\"checkbox\" id=\"setLock\"></label>\n          <label class=\"set-row\">Start with Windows <input type=\"checkbox\" id=\"setLogin\"></label>\n        </div>\n        <p class=\"fine\">Resize by dragging any edge or corner of the widget (hold Shift to snap to 10 px), or click the widget and press Ctrl + arrow keys to resize 1 px at a time. Prices from Yahoo Finance, including pre-market and after-hours trading.</p>\n      </div>\n    </section>\n\n    <div id=\"sizeTip\" class=\"size-tip\" hidden></div>\n  </div>\n  <script>/*__INIT__*/\n// Mobile bridge: gives the desktop renderer the same `window.widget` API,\n// backed by the Scriptable app (which polls __bridgeDrain and answers via __bridgeResolve).\n(function () {\n  let seq = 0;\n  const pending = {}, queue = [], handlers = {};\n  window.__bridgeDrain = () => JSON.stringify(queue.splice(0));\n  window.__bridgeResolve = (id, json) => {\n    const p = pending[id];\n    if (!p) return;\n    delete pending[id];\n    let v = null;\n    try { v = JSON.parse(json); } catch (e) {}\n    if (v && v.__error) p.reject(new Error(v.__error)); else p.resolve(v);\n  };\n  const call = (type, extra) => new Promise((resolve, reject) => {\n    const id = ++seq;\n    pending[id] = { resolve, reject };\n    queue.push(Object.assign({ id, type }, extra || {}));\n  });\n\n  let store = window.__INIT || { accounts: { individual: [], roth: [] }, activeAccount: 'individual', refreshSeconds: 5, displayMode: 0, theme: 'oled' };\n\n  window.widget = {\n    getStore: async () => store,\n    setStore: async (patch) => { store = Object.assign({}, store, patch); call('save', { store }); return store; },\n    fetchQuotes: (symbols) => call('quotes', { symbols }),\n    importFidelity: () => call('import'),\n    setBounds() {},\n    getBounds: async () => ({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }),\n    setEditing() {},\n    openMenu() { if (handlers['ui:edit']) handlers['ui:edit'](); },\n    hide() {}, quit() {},\n    on(channel, fn) { handlers[channel] = fn; }\n  };\n  document.documentElement.classList.add('mobile');\n})();\n\n</script>\n<script>\n// Stock Widget - renderer\nconst api = window.widget;\nconst $ = (id) => document.getElementById(id);\n\nconst ACCT_LABEL = { individual: 'Individual', roth: 'Roth IRA' };\nconst MODES = ['Today %', 'Today $', 'All-time $', 'All-time %'];\nconst MIN_W = 180, MIN_H = 180;\nconst CLOSED_SECS = 15;   // overnight / weekends\n\nlet store = null;\nlet quotes = {};       // SYMBOL -> quote\nlet errors = {};       // SYMBOL -> message\nlet lastPrices = {};   // key -> last price (for flash)\nlet lastUpdate = null;\nlet timer = null;\nlet editing = false;\nlet fetching = false;\nlet drafts = null;     // editor working copy { individual: [...], roth: [...] }\nlet edAcct = 'individual';\nlet preEditBounds = null;\n\nconst holdings = () => store.accounts[store.activeAccount] || [];\nconst allSymbols = () => [...new Set(Object.values(store.accounts).flat().map(h => h.symbol))];\n\n// ---------- formatting ----------\nconst fmtMoney = (v, cur = 'USD') => {\n  if (v == null || !isFinite(v)) return '\u2014';\n  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v); }\n  catch { return '$' + v.toFixed(2); }\n};\nconst fmtSigned = (v) => (v == null || !isFinite(v)) ? '\u2014' : (v >= 0 ? '+' : '\u2212') + fmtMoney(Math.abs(v));\nconst fmtPct = (v) => (v == null || !isFinite(v)) ? '\u2014' : (v >= 0 ? '+' : '\u2212') + Math.abs(v * 100).toFixed(2) + '%';\nconst fmtArrowPct = (v) => (v == null || !isFinite(v)) ? '' : (v > 0 ? '\u25b2 ' : v < 0 ? '\u25bc ' : '') + Math.abs(v * 100).toFixed(2) + '%';\nconst cls = (v) => (v == null || !isFinite(v) || Math.abs(v) < 1e-9) ? '' : (v > 0 ? 'up' : 'down');\nconst esc = (s) => String(s).replace(/[&<>\"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;', \"'\": '&#39;' }[c]));\nconst extLabel = (s) => s === 'pre' ? 'Pre-Market' : 'After Hours';\n\n// ---------- math ----------\nfunction positionStats(h) {\n  const q = quotes[h.symbol];\n  if (!q || q.price == null) return null;\n  const shares = +h.shares || 0;\n  const cost = h.cost != null && h.cost !== '' ? +h.cost : null;\n  const prev = q.prevClose ?? q.price;\n  const hasExt = q.extPrice != null;\n  return {\n    q, shares,\n    value: shares * q.price,\n    prevValue: shares * prev,\n    dayPct: prev ? (q.price - prev) / prev : 0,\n    dayGain: shares * (q.price - prev),\n    costBasis: cost != null ? shares * cost : null,\n    lifeGain: cost != null ? shares * (q.price - cost) : null,\n    lifePct: cost ? (q.price - cost) / cost : null,\n    extChg: hasExt ? q.extPrice - q.price : null,\n    extPct: hasExt && q.price ? (q.extPrice - q.price) / q.price : null,\n    extGain: hasExt ? shares * (q.extPrice - q.price) : null\n  };\n}\n\nfunction totals(list) {\n  let value = 0, prevValue = 0, life = 0, basis = 0, ext = 0, extBase = 0;\n  let any = false, anyLife = false, anyExt = false;\n  const sessions = new Set();\n  for (const h of list) {\n    const s = positionStats(h);\n    if (!s) continue;\n    any = true;\n    value += s.value; prevValue += s.prevValue;\n    if (s.lifeGain != null) { anyLife = true; life += s.lifeGain; basis += s.costBasis; }\n    if (s.extGain != null) { anyExt = true; ext += s.extGain; extBase += s.value; sessions.add(s.q.extSession); }\n  }\n  return {\n    any, value,\n    dayGain: value - prevValue,\n    dayPct: prevValue ? (value - prevValue) / prevValue : 0,\n    lifeGain: anyLife ? life : null,\n    lifePct: anyLife && basis ? life / basis : null,\n    extGain: anyExt ? ext : null,\n    extPct: anyExt && extBase ? ext / extBase : null,\n    extSession: sessions.has('pre') ? 'pre' : 'post'\n  };\n}\n\n// ---------- sparkline ----------\nfunction sparkSvg(q) {\n  const pts = (q.spark || []).slice();\n  if (pts.length < 2) return '<svg class=\"spark\"></svg>';\n  const base = q.prevClose ?? pts[0];\n  const min = Math.min(...pts, base), max = Math.max(...pts, base);\n  const W = 64, H = 28, pad = 2, span = (max - min) || 1;\n  const x = (i) => (i / (pts.length - 1)) * W;\n  const y = (v) => pad + (1 - (v - min) / span) * (H - pad * 2);\n  const d = pts.map((v, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1)).join(' ');\n  const color = q.price >= base ? 'var(--green)' : 'var(--red)';\n  const by = y(base).toFixed(1);\n  return `<svg class=\"spark\" viewBox=\"0 0 ${W} ${H}\" preserveAspectRatio=\"none\">\n    <line x1=\"0\" y1=\"${by}\" x2=\"${W}\" y2=\"${by}\" stroke=\"rgba(255,255,255,.25)\" stroke-width=\"1\" stroke-dasharray=\"2 2\"/>\n    <path d=\"${d}\" fill=\"none\" stroke=\"${color}\" stroke-width=\"1.6\" stroke-linejoin=\"round\" stroke-linecap=\"round\"/>\n  </svg>`;\n}\n\nfunction badgeFor(s) {\n  switch (store.displayMode) {\n    case 1: return { text: fmtSigned(s.dayGain), c: cls(s.dayGain) };\n    case 2: return s.lifeGain == null ? { text: 'add cost', c: '' } : { text: fmtSigned(s.lifeGain), c: cls(s.lifeGain) };\n    case 3: return s.lifePct == null ? { text: 'add cost', c: '' } : { text: fmtPct(s.lifePct), c: cls(s.lifePct) };\n    default: return { text: fmtPct(s.dayPct), c: cls(s.dayPct) };\n  }\n}\n\nfunction setStat(id, amt, pct, hint) {\n  const el = $(id);\n  const a = el.querySelector('.amt'), p = el.querySelector('.pct');\n  if (hint) { a.textContent = '\u2014'; a.className = 'amt'; p.textContent = hint; p.className = 'pct hint'; return; }\n  a.textContent = fmtSigned(amt); a.className = 'amt ' + cls(amt);\n  p.textContent = fmtArrowPct(pct); p.className = 'pct ' + cls(pct);\n}\n\nfunction flash(el, key, val) {\n  const old = lastPrices[key];\n  if (old != null && val != null && val !== old) {\n    el.classList.add(val > old ? 'flash-up' : 'flash-down');\n    setTimeout(() => el.classList.remove('flash-up', 'flash-down'), 700);\n  }\n  if (val != null) lastPrices[key] = val;\n}\n\n// ---------- render ----------\nfunction render() {\n  const acct = store.activeAccount;\n  const list = holdings();\n  const everything = Object.values(store.accounts).flat();\n  const t = totals(everything);          // top section = Individual + Roth combined\n  const ta = totals(list);               // this tab only\n\n  $('acctTitle').textContent = 'Total Portfolio';\n  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.acct === acct));\n\n  $('total').textContent = t.any ? fmtMoney(t.value) : (everything.length ? '\u2026' : '$0.00');\n  if (t.any) setStat('statDay', t.dayGain, t.dayPct); else setStat('statDay', null, null, everything.length ? 'loading' : ' ');\n  if (t.lifeGain != null) setStat('statLife', t.lifeGain, t.lifePct);\n  else setStat('statLife', null, null, t.any ? 'add avg cost' : ' ');\n  const se = $('statExt');\n  se.hidden = t.extGain == null;\n  if (t.extGain != null) { se.querySelector('.lbl').textContent = extLabel(t.extSession); setStat('statExt', t.extGain, t.extPct); }\n\n  // status pill\n  const qs = Object.values(quotes);\n  const sess = currentSession();\n  const allFailed = allSymbols().length && !qs.length && Object.keys(errors).length;\n  $('status').className = 'status ' + (allFailed ? 'err' : qs.length ? sess : '');\n  $('statusText').textContent = allFailed ? 'Offline'\n    : !qs.length ? (allSymbols().length ? 'Loading\u2026' : '')\n    : { open: 'Market Open', pre: 'Pre-Market', post: 'After Hours', closed: 'Market Closed' }[sess];\n\n  $('modeLbl').textContent = MODES[store.displayMode] + ' \u21c5';\n  // caption: this account's own value and day change\n  $('holdCount').innerHTML = `<b>${ACCT_LABEL[acct]}</b> \u00b7 ${list.length} holding${list.length === 1 ? '' : 's'}` +\n    (ta.any ? ` \u00b7 ${fmtMoney(ta.value)} <span class=\"${cls(ta.dayGain)}\">${fmtSigned(ta.dayGain)}</span>` : '');\n  $('empty').hidden = list.length > 0;\n  $('emptyText').textContent = `Add the stocks in your ${ACCT_LABEL[acct]} account to see live prices and your gains.`;\n\n  const rows = list.map(h => ({ h, s: positionStats(h) }))\n    .sort((a, b) => (b.s?.value ?? -1) - (a.s?.value ?? -1));\n\n  $('list').innerHTML = rows.map(({ h, s }) => {\n    if (!s) {\n      const err = errors[h.symbol];\n      return `<div class=\"row ${err ? 'err' : ''}\">\n        <div class=\"left\"><div class=\"sym\">${esc(h.symbol)}</div><div class=\"sub\">${esc(+h.shares || 0)} shares</div></div>\n        <svg class=\"spark\"></svg>\n        <div class=\"right\"><div class=\"price\">${err ? esc(err) : '\u2026'}</div></div></div>`;\n    }\n    const b = badgeFor(s);\n    const q = s.q;\n    const tip = [\n      q.name,\n      `${s.shares} shares \u00b7 ${fmtMoney(s.value)}`,\n      `Today: ${fmtSigned(s.dayGain)} (${fmtPct(s.dayPct)})`,\n      s.lifeGain != null ? `All time: ${fmtSigned(s.lifeGain)} (${fmtPct(s.lifePct)})` : 'All time: add avg cost in Edit Holdings',\n      q.extPrice != null ? `${extLabel(q.extSession)}: ${fmtMoney(q.extPrice)} (${fmtPct(s.extPct)}) \u00b7 position ${fmtSigned(s.extGain)}` : ''\n    ].filter(Boolean).join('\\n');\n    const ext = q.extPrice != null ? `<div class=\"ext\">\n        <span class=\"ext-lbl\">${extLabel(q.extSession)}</span>\n        <span class=\"ext-px\" data-k=\"x:${esc(h.symbol)}\">${fmtMoney(q.extPrice, q.currency)}</span>\n        <span class=\"${cls(s.extChg)}\">${fmtSigned(s.extChg)} (${fmtPct(s.extPct)})</span>\n      </div>` : '';\n    return `<div class=\"row\" title=\"${esc(tip)}\">\n      <div class=\"left\"><div class=\"sym\">${esc(h.symbol)}</div><div class=\"sub\">${esc(q.name)}</div></div>\n      ${sparkSvg(q)}\n      <div class=\"right\">\n        <div class=\"price\" data-k=\"p:${esc(h.symbol)}\">${fmtMoney(q.price, q.currency)}</div>\n        <button class=\"badge ${b.c}\">${b.text}</button>\n      </div>${ext}</div>`;\n  }).join('');\n\n  document.querySelectorAll('[data-k]').forEach(el => {\n    const [kind, sym] = el.dataset.k.split(':');\n    const q = quotes[sym];\n    flash(el, el.dataset.k, kind === 'p' ? q?.price : q?.extPrice);\n  });\n\n  tickUpdated();\n}\n\n// \"Live \u00b7 updated 3s ago\" ticker \u2014 makes it obvious the feed is alive\nfunction tickUpdated() {\n  const el = $('updated');\n  if (!lastUpdate) { el.textContent = allSymbols().length ? 'Connecting\u2026' : ''; el.style.color = ''; return; }\n  const secs = Math.round((Date.now() - lastUpdate) / 1000);\n  const fast = currentSession() !== 'closed';\n  const expected = fast ? (+store.refreshSeconds || 5) : CLOSED_SECS;\n  const stale = secs > expected * 3 + 10;\n  const ago = secs < 60 ? `${secs}s ago` : `${Math.floor(secs / 60)}m ago`;\n  el.textContent = (fast && !stale ? '\u25cf Live \u00b7 ' : '') + 'Updated ' + ago;\n  el.style.color = stale ? 'var(--red)' : (fast ? 'var(--green)' : '');\n}\nsetInterval(() => { if (store && !editing) tickUpdated(); }, 1000);\n\n// US market hours by the clock (Eastern Time), used alongside what Yahoo reports\nfunction clockSession() {\n  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(new Date());\n  const get = (t) => (parts.find(x => x.type === t) || {}).value;\n  const wd = get('weekday');\n  if (wd === 'Sat' || wd === 'Sun') return 'closed';\n  const mins = (+get('hour') % 24) * 60 + +get('minute');\n  if (mins >= 240 && mins < 570) return 'pre';     // 4:00 - 9:30 AM\n  if (mins >= 570 && mins < 960) return 'open';    // 9:30 AM - 4:00 PM\n  if (mins >= 960 && mins < 1200) return 'post';   // 4:00 - 8:00 PM\n  return 'closed';\n}\n\nfunction currentSession() {\n  const qs = Object.values(quotes);\n  for (const s of ['open', 'pre', 'post']) if (qs.some(q => q.session === s)) return s;\n  return clockSession();   // Yahoo sometimes mislabels the session; trust the clock then\n}\n\nfunction applyLayout() {\n  const w = $('widget');\n  const W = window.innerWidth, H = window.innerHeight;\n  const compact = !editing && (W < 300 || H < 230);\n  const tiny = compact && H < 190;\n  w.className = ['widget',\n    store.theme === 'oled' ? 'theme-oled' : '',\n    store.locked ? 'locked locked-size' : '',\n    compact ? 'compact' : '', compact && H < 270 ? 'short' : '', tiny ? 'tiny' : ''].filter(Boolean).join(' ');\n}\nwindow.addEventListener('resize', () => store && applyLayout());\n\n// ---------- polling ----------\nasync function refresh() {\n  clearTimeout(timer);\n  if (fetching) return;\n  fetching = true;\n  const syms = allSymbols();   // fetch both accounts so switching tabs is instant\n  try {\n    if (syms.length) {\n      const res = await api.fetchQuotes(syms);\n      let okCount = 0;\n      for (const r of res) {\n        if (r.ok) { quotes[r.symbol] = r.data; delete errors[r.symbol]; okCount++; }\n        else errors[r.symbol] = r.error;\n      }\n      if (okCount) lastUpdate = Date.now();\n    }\n  } catch (e) { console.error(e); }\n  fetching = false;\n  if (!editing) render();\n  // fast polling in pre-market, regular and after-hours sessions\n  const secs = currentSession() !== 'closed' ? (+store.refreshSeconds || 5) : CLOSED_SECS;\n  timer = setTimeout(refresh, secs * 1000);\n}\n\n// ---------- account tabs ----------\nasync function switchAccount(acct) {\n  if (!ACCT_LABEL[acct] || acct === store.activeAccount) return;\n  store = await api.setStore({ activeAccount: acct });\n  render();\n}\ndocument.querySelectorAll('#tabs button').forEach(b => b.onclick = () => switchAccount(b.dataset.acct));\n\n// ---------- resizing (custom handles = pixel-precise, works on transparent windows) ----------\nconst sizeTip = $('sizeTip');\nlet tipTimer;\nfunction showSize(w, h, persist) {\n  sizeTip.textContent = `${Math.round(w)} \u00d7 ${Math.round(h)}`;\n  sizeTip.hidden = false;\n  clearTimeout(tipTimer);\n  if (!persist) tipTimer = setTimeout(() => sizeTip.hidden = true, 900);\n}\n\nfunction initResize() {\n  for (const d of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {\n    const el = document.createElement('div');\n    el.className = 'rz rz-' + d;\n    $('widget').appendChild(el);\n    el.addEventListener('pointerdown', (e) => {\n      if (store.locked || e.button !== 0) return;\n      e.preventDefault();\n      el.setPointerCapture(e.pointerId);\n      const st = { x: e.screenX, y: e.screenY, bx: window.screenX, by: window.screenY, bw: window.outerWidth, bh: window.outerHeight };\n      let last = null, raf = null;\n      const move = (ev) => {\n        let x = st.bx, y = st.by, w = st.bw, h = st.bh;\n        const dx = ev.screenX - st.x, dy = ev.screenY - st.y;\n        if (d.includes('e')) w = st.bw + dx;\n        if (d.includes('s')) h = st.bh + dy;\n        if (d.includes('w')) w = st.bw - dx;\n        if (d.includes('n')) h = st.bh - dy;\n        if (ev.shiftKey) { w = Math.round(w / 10) * 10; h = Math.round(h / 10) * 10; }\n        w = Math.max(MIN_W, w); h = Math.max(MIN_H, h);\n        if (d.includes('w')) x = st.bx + st.bw - w;   // keep the opposite edge pinned\n        if (d.includes('n')) y = st.by + st.bh - h;\n        last = { x, y, width: w, height: h };\n        showSize(w, h, true);\n        if (!raf) raf = requestAnimationFrame(() => { raf = null; api.setBounds(last); });\n      };\n      const up = () => {\n        el.removeEventListener('pointermove', move);\n        el.removeEventListener('pointerup', up);\n        el.removeEventListener('pointercancel', up);\n        if (last) { api.setBounds(last); showSize(last.width, last.height); } else sizeTip.hidden = true;\n      };\n      el.addEventListener('pointermove', move);\n      el.addEventListener('pointerup', up);\n      el.addEventListener('pointercancel', up);\n    });\n  }\n}\n\n// Ctrl + arrows: resize 1px (Ctrl+Shift: 10px)\ndocument.addEventListener('keydown', (e) => {\n  if (editing || store.locked || !e.ctrlKey) return;\n  const step = e.shiftKey ? 10 : 1;\n  const map = { ArrowRight: [step, 0], ArrowLeft: [-step, 0], ArrowDown: [0, step], ArrowUp: [0, -step] };\n  const m = map[e.key];\n  if (!m) return;\n  e.preventDefault();\n  const w = Math.max(MIN_W, window.outerWidth + m[0]), h = Math.max(MIN_H, window.outerHeight + m[1]);\n  api.setBounds({ width: w, height: h });\n  showSize(w, h);\n});\n\n// ---------- editor ----------\nfunction edRow(h = {}) {\n  const div = document.createElement('div');\n  div.className = 'ed-row';\n  div.innerHTML = `\n    <input class=\"sym-in\" placeholder=\"AAPL\" maxlength=\"12\" value=\"${esc(h.symbol || '')}\">\n    <input class=\"sh-in\" placeholder=\"10\" inputmode=\"decimal\" value=\"${h.shares ?? ''}\">\n    <input class=\"cost-in\" placeholder=\"150.00 (optional)\" inputmode=\"decimal\" value=\"${h.cost ?? ''}\">\n    <button class=\"del\" title=\"Remove\">\u2715</button>`;\n  div.querySelector('.del').onclick = () => div.remove();\n  return div;\n}\n\nfunction readRows() {\n  return [...$('edRows').querySelectorAll('.ed-row')].map(r => ({\n    el: r,\n    symbol: r.querySelector('.sym-in').value.trim().toUpperCase(),\n    shares: r.querySelector('.sh-in').value.trim(),\n    cost: r.querySelector('.cost-in').value.trim()\n  }));\n}\nfunction stashRows() {\n  drafts[edAcct] = readRows().filter(r => r.symbol || r.shares || r.cost)\n    .map(({ symbol, shares, cost }) => ({ symbol, shares, cost }));\n}\nfunction showEdAccount(acct) {\n  edAcct = acct;\n  document.querySelectorAll('#edTabs button').forEach(b => b.classList.toggle('on', b.dataset.acct === acct));\n  const rows = $('edRows'); rows.innerHTML = '';\n  (drafts[acct].length ? drafts[acct] : [{}]).forEach(h => rows.appendChild(edRow(h)));\n}\ndocument.querySelectorAll('#edTabs button').forEach(b => b.onclick = () => {\n  if (b.dataset.acct === edAcct) return;\n  stashRows(); $('edMsg').textContent = ''; showEdAccount(b.dataset.acct);\n});\n\nasync function openEditor() {\n  editing = true;\n  api.setEditing(true);\n  preEditBounds = await api.getBounds();\n  drafts = {\n    individual: (store.accounts.individual || []).map(h => ({ ...h })),\n    roth: (store.accounts.roth || []).map(h => ({ ...h }))\n  };\n  $('front').hidden = true; $('back').hidden = false;\n  applyLayout();\n  showEdAccount(store.activeAccount);\n  $('edMsg').textContent = ''; $('edMsg').className = 'ed-msg';\n  $('setRefresh').value = String(store.refreshSeconds);\n  $('setTop').checked = !!store.alwaysOnTop;\n  $('setLock').checked = !!store.locked;\n  $('setLogin').checked = !!store.launchAtLogin;\n  markTheme(store.theme);\n  if (preEditBounds) api.setBounds({ width: Math.max(380, preEditBounds.width), height: Math.max(600, preEditBounds.height), keepOnScreen: true });\n}\n\nfunction validate(list) {\n  const out = [], seen = new Set(), problems = [];\n  for (const r of list) {\n    if (!r.symbol && !String(r.shares ?? '').trim()) continue;\n    const symbol = String(r.symbol).trim().toUpperCase();\n    const shares = parseFloat(String(r.shares ?? '').replace(/[,$]/g, ''));\n    const costRaw = String(r.cost ?? '').replace(/[,$]/g, '').trim();\n    const cost = costRaw === '' ? null : parseFloat(costRaw);\n    const bad = { sym: !/^[A-Z0-9.\\-^=]{1,12}$/.test(symbol) || seen.has(symbol), sh: !(shares > 0), cost: cost != null && !(cost >= 0) };\n    if (seen.has(symbol)) problems.push(`${symbol} is listed twice \u2014 combine into one row.`);\n    if (bad.sym || bad.sh || bad.cost) { problems.push(''); r.bad = bad; continue; }\n    seen.add(symbol);\n    out.push({ symbol, shares, cost });\n  }\n  return { out, problems };\n}\n\nasync function closeEditor() {\n  // validate the visible account with field highlighting\n  const visible = readRows();\n  visible.forEach(r => r.el.querySelectorAll('input').forEach(i => i.classList.remove('bad')));\n  const v = validate(visible);\n  if (v.problems.length) {\n    visible.forEach(r => {\n      if (!r.bad) return;\n      if (r.bad.sym) r.el.querySelector('.sym-in').classList.add('bad');\n      if (r.bad.sh) r.el.querySelector('.sh-in').classList.add('bad');\n      if (r.bad.cost) r.el.querySelector('.cost-in').classList.add('bad');\n    });\n    $('edMsg').className = 'ed-msg';\n    $('edMsg').textContent = v.problems.find(Boolean) || 'Fix the highlighted fields.';\n    return;\n  }\n  stashRows();\n  const other = edAcct === 'individual' ? 'roth' : 'individual';\n  const vo = validate(drafts[other]);\n  if (vo.problems.length) {\n    showEdAccount(other);\n    $('edMsg').className = 'ed-msg';\n    $('edMsg').textContent = `Check the ${ACCT_LABEL[other]} list: ` + (vo.problems.find(Boolean) || 'some fields are invalid.');\n    return;\n  }\n  const accounts = { [edAcct]: v.out, [other]: vo.out };\n  const theme = document.querySelector('#setTheme button.on')?.dataset.theme || store.theme;\n  store = await api.setStore({\n    accounts, theme,\n    refreshSeconds: +$('setRefresh').value,\n    alwaysOnTop: $('setTop').checked,\n    locked: $('setLock').checked,\n    launchAtLogin: $('setLogin').checked\n  });\n  const keep = new Set(allSymbols());\n  for (const k of Object.keys(quotes)) if (!keep.has(k)) delete quotes[k];\n  for (const k of Object.keys(errors)) if (!keep.has(k)) delete errors[k];\n\n  editing = false;\n  $('back').hidden = true; $('front').hidden = false;\n  if (preEditBounds) api.setBounds({ width: preEditBounds.width, height: preEditBounds.height });\n  setTimeout(() => api.setEditing(false), 500);\n  applyLayout();\n  render();\n  refresh();\n}\n\nfunction markTheme(theme) {\n  document.querySelectorAll('#setTheme button').forEach(b => b.classList.toggle('on', b.dataset.theme === (theme || 'default')));\n}\ndocument.querySelectorAll('#setTheme button').forEach(b => b.onclick = () => {\n  markTheme(b.dataset.theme);\n  $('widget').classList.toggle('theme-oled', b.dataset.theme === 'oled');\n});\n\nfunction mergeHoldings(a, b) {\n  const m = new Map();\n  for (const h of [...a, ...b]) {\n    const sym = String(h.symbol).toUpperCase();\n    const sh = +h.shares || 0;\n    const cost = h.cost === '' || h.cost == null ? null : +h.cost;\n    const cur = m.get(sym) || { symbol: sym, shares: 0, costTotal: 0, costKnown: true };\n    cur.shares += sh;\n    if (cost == null) cur.costKnown = false; else cur.costTotal += cost * sh;\n    m.set(sym, cur);\n  }\n  return [...m.values()].map(c => ({\n    symbol: c.symbol, shares: +c.shares.toFixed(6),\n    cost: c.costKnown && c.shares ? +(c.costTotal / c.shares).toFixed(4) : null\n  }));\n}\n\n$('importFid').onclick = async () => {\n  const msg = $('edMsg');\n  msg.className = 'ed-msg'; msg.textContent = '';\n  const r = await api.importFidelity();\n  if (r.canceled) return;\n  if (r.error) { msg.textContent = r.error; return; }\n  stashRows();   // keep anything typed in the visible tab\n\n  // Decide which tab each Fidelity account goes to.\n  const bucketFor = (name, single) => {\n    if (/roth/i.test(name)) return 'roth';\n    if (/individual|brokerage|joint/i.test(name)) return 'individual';\n    return single ? edAcct : 'individual';   // unnamed single-account file -> the tab you're on\n  };\n  const incoming = {};\n  for (const g of r.groups) {\n    const b = bucketFor(g.name, r.groups.length === 1);\n    incoming[b] = mergeHoldings(incoming[b] || [], g.holdings);\n  }\n  // Only replace the account(s) that are in the file; the other keeps its holdings.\n  const parts = [];\n  for (const b of Object.keys(incoming)) {\n    drafts[b] = incoming[b];\n    parts.push(`${incoming[b].length} ${ACCT_LABEL[b]}`);\n  }\n  const kept = Object.keys(ACCT_LABEL).filter(b => !incoming[b]);\n  showEdAccount(incoming[edAcct] ? edAcct : Object.keys(incoming)[0]);\n  msg.className = 'ed-msg ok';\n  msg.textContent = `Imported ${parts.join(' and ')} positions from ${r.file}.` +\n    (kept.length ? ` ${kept.map(k => ACCT_LABEL[k]).join(', ')} unchanged.` : '') + ' Press Done to save.';\n};\n\n// ---------- events ----------\n$('menuBtn').onclick = () => api.openMenu();\ndocument.addEventListener('contextmenu', (e) => { if (!editing) { e.preventDefault(); api.openMenu(); } });\n$('emptyAdd').onclick = openEditor;\n$('addRow').onclick = () => { const r = edRow(); $('edRows').appendChild(r); r.querySelector('input').focus(); };\n$('doneBtn').onclick = closeEditor;\ndocument.addEventListener('keydown', (e) => { if (editing && e.key === 'Enter') closeEditor(); });\n\nasync function cycleMode() {\n  store = await api.setStore({ displayMode: (store.displayMode + 1) % MODES.length });\n  render();\n}\n$('list').addEventListener('click', (e) => { if (e.target.closest('.badge')) cycleMode(); });\n$('modeLbl').onclick = cycleMode;\n\napi.on('ui:edit', () => { if (!editing) openEditor(); });\napi.on('ui:refresh', refresh);\napi.on('ui:account', switchAccount);\napi.on('ui:preset', (b) => { api.setBounds({ ...b, keepOnScreen: true }); showSize(b.width, b.height); });\napi.on('ui:toast', (text) => {\n  sizeTip.textContent = text; sizeTip.hidden = false;\n  clearTimeout(tipTimer); tipTimer = setTimeout(() => sizeTip.hidden = true, 3000);\n});\napi.on('ui:settings', (s) => { store = s; applyLayout(); render(); });\n\n// refresh right away when the PC wakes / network returns\nwindow.addEventListener('online', refresh);\ndocument.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });\n\n(async function init() {\n  store = await api.getStore();\n  initResize();\n  applyLayout();\n  render();\n  if (!allSymbols().length) openEditor();\n  refresh();\n})();\n\n</script>\n</body>\n</html>\n";

const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const ACCT_LABEL = { individual: 'Individual', roth: 'Roth IRA' };
const DEFAULTS = {
  accounts: { individual: [], roth: [] },
  activeAccount: 'individual',
  refreshSeconds: 5,
  displayMode: 0,
  theme: 'oled'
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
        time: m.regularMarketTime ? m.regularMarketTime * 1000 : Date.now()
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
  const wv = new WebView();
  await wv.loadHTML(HTML.replace('/*__INIT__*/', `window.__INIT = ${JSON.stringify(store)};`));

  const reply = (id, value) => withTimeout(
    wv.evaluateJavaScript(`__bridgeResolve(${id}, ${JSON.stringify(JSON.stringify(value === undefined ? null : value))})`), 3000, null
  ).catch(() => {});

  const handle = async (m) => {
    let res;
    try {
      if (m.type === 'quotes') res = await fetchQuotes(m.symbols || []);
      else if (m.type === 'save') { store = m.store; saveStore(store); res = true; }
      else if (m.type === 'import') res = await importCsv();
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

async function buildWidget() {
  const store = loadStore();
  const family = config.widgetFamily || 'large';
  const param = String(args.widgetParameter || '').toLowerCase();
  const only = param.includes('roth') ? 'roth' : param.includes('ind') ? 'individual' : null;
  const raw = only ? store.accounts[only] : [...store.accounts.individual, ...store.accounts.roth];
  const holdings = mergeBySymbol(raw);

  const quotes = {};
  if (holdings.length) {
    for (const r of await fetchQuotes(holdings.map(h => h.symbol))) if (r.ok) quotes[r.symbol] = r.data;
  }
  const t = computeTotals(holdings, quotes);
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
