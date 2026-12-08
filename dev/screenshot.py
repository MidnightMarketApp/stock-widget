#!/usr/bin/env python3
"""Screenshot the Midnight Market widget UI without Electron, using sample holdings and prices.
Usage: python3 dev/screenshot.py OUT_DIR [--steps steps.json] [--time 2026-12-08T13:30:00-05:00]
Default shots: list, allocation, history, overnight, OLED theme, Edit Holdings.
steps.json (optional, for showing a new feature): [{"name": "my-feature", "click": ["#someButton"], "eval": "js code", "wait": 500, "width": 380, "height": 470}]
Run from the repo root. Needs: pip install playwright (uses /usr/bin/google-chrome)."""
import json, os, sys, pathlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
out = pathlib.Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
extra = json.load(open(sys.argv[sys.argv.index('--steps') + 1])) if '--steps' in sys.argv else []

MOCK = r"""
(() => {
  const holdings = { individual: [ {symbol:'NVDA',shares:12,cost:410}, {symbol:'AAPL',shares:20,cost:172}, {symbol:'AMD',shares:30,cost:118}, {symbol:'MSFT',shares:8,cost:330}, {symbol:'SOFI',shares:150,cost:8.4} ],
                     roth: [ {symbol:'VOO',shares:14,cost:402}, {symbol:'META',shares:6,cost:355}, {symbol:'VST',shares:10,cost:96} ] };
  const px = { NVDA:[178.4,174.9], AAPL:[231.2,233.0], AMD:[212.6,205.1], MSFT:[468.9,465.2], SOFI:[24.6,25.3], VOO:[561.2,557.9], META:[712.4,701.8], VST:[188.3,191.0], TSLA:[402.1,395.5] };
  const day = Date.now() - 6*3600e3;
  const EXT = { AMD:1.0048, AAPL:0.9971, MSFT:1.0021 };
  const WK = { NVDA:[1.04,0.55], AAPL:[1.12,0.78], AMD:[1.3,0.6], MSFT:[1.01,0.72], SOFI:[1.45,0.9], VOO:[1.02,0.8], META:[1.25,0.7], VST:[1.6,0.97], TSLA:[1.15,0.5] };
  let store = { accounts: holdings, activeAccount:'individual', width:380, height:470, displayMode:0, theme:'default', watchlist:['TSLA'], alerts:[],
    history: Array.from({length:120},(_,i)=>{ const d=new Date(Date.now()-(119-i)*864e5); const v=42000+i*95+Math.sin(i/6)*900; return { d:d.toISOString().slice(0,10), t:v, i:v*0.62, r:v*0.38 }; }),
    view:'list', refreshSeconds:5, autoImport:true, discordShare:true, hasAlpaca:false };
  const quote = (s) => { const [p,c] = px[s] || [100,99]; const spark = Array.from({length:78},(_,i)=> c + (p-c)*(i/77) + Math.sin(i/5)*p*0.004);
    return { symbol:s, name:s+' Inc.', price:p, prevClose:c, extPrice:(EXT[s]?p*EXT[s]:null), extSession:(EXT[s]?'post':null), extTime:(EXT[s]?Date.now():null), currency:'USD', spark, session:'open', marketOpen:true,
             time:Date.now(), dayHigh:p*1.01, dayLow:c*0.99, wkHigh:p*(WK[s]||[1.3,0.6])[0], wkLow:p*(WK[s]||[1.3,0.6])[1], volume:31000000 }; };
  const listeners = {};
  window.__emit = (ch, p) => (listeners[ch]||[]).forEach(f => f(p));
  window.widget = {
    getStore: async () => JSON.parse(JSON.stringify(store)),
    setStore: async (patch) => { store = { ...store, ...patch }; return JSON.parse(JSON.stringify(store)); },
    fetchQuotes: async (syms) => syms.map(s => ({ symbol:s, ok:true, data:quote(s) })),
    fetchChart: async (s, range) => { const q = quote(s); const [p, c] = px[s] || [100, 99];
      const R = { live: [390, 60e3, 0.01], week: [390, 5 * 60e3, 0.03], pm1: [160, 4.5 * 3600e3, 0.08], pm3: [450, 4.8 * 3600e3, 0.15],
                  py1: [252, 1.45 * 864e5, 0.35], py5: [1260, 1.45 * 864e5, 0.9], '5d': [130, 2700e3, 0.03], '1y': [252, 1.45 * 864e5, 0.35], '5y': [1260, 1.45 * 864e5, 0.9] }[range] || [78, 300e3, 0.01];
      const [n, step, grow] = R, seed = s.charCodeAt(0) + s.length, startV = c * (1 - grow);
      const pts = Array.from({ length: n }, (_, i) => ({ t: Date.now() - (n - i) * step,
        v: startV + (c - startV) * (i / (n - 1)) + Math.sin(i / (7 + seed % 5) + seed) * p * 0.006 * (1 + grow * 4) + Math.sin(i / 2.3 + seed) * p * 0.0015 }));
      return { points: pts, prevClose: q.prevClose }; },
    importFidelity: async () => null, setAlpaca: async () => ({}), fetchOvernight: async () => [], setBot: async () => store,
    botStatus: async () => ({ state:'off' }), discordLink: async () => ({ ok:false }), discordUnlink: async () => store,
    notify(){}, setBounds(){}, getBounds: async () => ({ x:0, y:0, width:store.width, height:store.height }), setEditing(){}, openMenu(){}, hide(){}, quit(){},
    on: (ch, fn) => { (listeners[ch] = listeners[ch] || []).push(fn); }
  };
})();
"""

def shot(page, name, w=380, h=470, click=(), js=None, wait=700):
    page.set_viewport_size({'width': w, 'height': h})
    page.goto((ROOT / 'src' / 'index.html').as_uri()); page.wait_for_timeout(1200)
    for sel in click: page.click(sel); page.wait_for_timeout(300)
    if js: page.evaluate(js)
    page.wait_for_timeout(wait)
    p = out / f'{name}.png'; page.screenshot(path=str(p)); print(p)

with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--allow-file-access-from-files'])
    page = b.new_page(device_scale_factor=2)
    page.add_init_script(MOCK)
    if '--time' in sys.argv:   # pretend it's this moment, e.g. --time 2026-12-08T13:30:00-05:00 for a midday trading look
        import datetime as _dt
        page.clock.set_fixed_time(_dt.datetime.fromisoformat(sys.argv[sys.argv.index('--time') + 1]))
    page.on('pageerror', lambda e: print('PAGE ERROR:', e))
    shot(page, '1-list')
    for i, v in enumerate(['alloc', 'hist', 'night'], 2):
        shot(page, f'{i}-{v}', js=f"document.querySelector('[data-view=\"{v}\"]')?.click()")
    shot(page, '5-oled', js="window.widget.setStore({theme:'oled'}).then(s=>window.__emit('ui:settings', s))")
    shot(page, '6-edit-holdings', h=640, js="window.__emit('ui:edit')")
    for s in extra:
        shot(page, s['name'], s.get('width', 380), s.get('height', 470), s.get('click', []), s.get('eval'), s.get('wait', 700))
    b.close()
