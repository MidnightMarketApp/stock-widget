// Midnight Market for iPhone: runs the desktop app's own logic (copied from main.js at build time) inside the app,
// with a few stand-ins for desktop-only things. Talks to the native app through window.webkit.messageHandlers.native.
(function () {
  'use strict';
  const nativeCall = (op, args) => window.webkit.messageHandlers.native.postMessage(Object.assign({ op }, args || {}));
  const handlers = {};            // renderer's api.on(channel, fn)
  const send = (ch, payload) => { if (handlers[ch]) handlers[ch](payload); };

  // ----- stand-ins for Node / Electron -----
  async function fetch(url, opts = {}) {
    const r = await nativeCall('fetch', { url: String(url), method: opts.method || 'GET', headers: opts.headers || {}, body: typeof opts.body === 'string' ? opts.body : null });
    const text = r.body || '';
    return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => text, json: async () => JSON.parse(text) };
  }
  const b64 = {
    enc: (s) => btoa(unescape(encodeURIComponent(s))),
    dec: (s) => decodeURIComponent(escape(atob(s))),
  };
  const Buffer = {
    from(v, enc) {
      let s = String(v);
      if (enc === 'base64url') s = b64.dec(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
      else if (enc === 'base64') s = b64.dec(s);
      return { toString: (e) => e === 'base64' ? b64.enc(s) : s };
    }
  };
  const picked = {};             // file id -> text, from the native file picker
  const path = { basename: (p) => String(p).split('/').pop(), join: (...a) => a.join('/'), dirname: (p) => String(p).split('/').slice(0, -1).join('/') };
  const fs = { readFileSync: (id) => { if (!(id in picked)) throw new Error('file not found'); return picked[id]; } };
  const dialog = {
    async showOpenDialog(_w, o) {
      const files = await nativeCall('pick', { multiple: (o.properties || []).includes('multiSelections') });
      if (!files || !files.length) return { canceled: true, filePaths: [] };
      const ids = files.map((f, k) => { const id = `${Date.now()}-${k}/${f.name}`; picked[id] = f.text; return id; });
      return { canceled: false, filePaths: ids };
    }
  };
  const app = { getPath: () => '' };
  const safeStorage = { isEncryptionAvailable: () => false };
  const net = { fetch };
  const require = (m) => m === 'electron' ? { net, BrowserWindow: null } : m === 'path' ? path : m === 'fs' ? fs : {};
  const Notification = { isSupported: () => true };
  const ipc = {};
  const ipcMain = { handle: (ch, fn) => { ipc[ch] = fn; }, on: (ch, fn) => { ipc[ch] = fn; } };
  const win = null, bot = null;
  const applySettings = () => {}, rebuildTrayMenu = () => {};

  // ----- the store (kept by the native app in the shared App Group, so the home screen widgets see it too) -----
  let data = null;
  let saveTimer = null;
  async function flushSave() {
    clearTimeout(saveTimer);
    const ok = await nativeCall('save', { json: JSON.stringify(data) });
    if (ok === false) throw new Error('Native storage rejected the save');
  }
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => flushSave().catch(() => send('ui:toast', 'Could not save changes on this device.')), 200);
  }

  /*__MAIN__*/

  const invoke = (ch, ...a) => Promise.resolve(ipc[ch]({}, ...a));
  setInterval(() => { syncDiscord(false).catch(() => {}); }, 30 * 60 * 1000);

  // ----- the same window.widget API the desktop preload gives the screens -----
  let ready = null;
  async function boot() {
    let saved = null;
    try { saved = JSON.parse((await nativeCall('load')) || 'null'); } catch {}
    data = { ...DEFAULTS, theme: 'oled', ...(saved || {}) };
    data.accounts = { individual: [], roth: [], ...(data.accounts || {}) };
    if (!saved) save();
  }
  const api = {
    getStore: async () => { await ready; return invoke('store:get'); },
    setStore: async (patch) => {
      await ready;
      if (!patch?.accounts) return invoke('store:set', patch);
      // Done must reach the shared store even if the app is backgrounded immediately.
      const previous = data;
      let pending;
      try {
        const result = ipc['store:set']({}, patch);
        pending = data;
        await flushSave();
        for (const a of ACCOUNTS) delete rolledFrom[a];
        return result;
      } catch (err) {
        // Keep the editor's draft for retry, without committing a failed
        // write on the next unrelated save or reverting a newer operation.
        if (data === pending) data = previous;
        send('ui:toast', 'Could not save holdings. Tap Done to retry.');
        throw err;
      }
    },
    fetchQuotes: (s) => invoke('quotes:fetch', s),
    importFidelity: () => invoke('import:fidelity'),
    importActivity: async (a) => {
      await ready;
      // Unlike Electron, this bridge shares objects with the editor. Keep its
      // pre-import snapshots intact so rollDrafts can see which shares changed.
      data.accounts = { ...data.accounts };
      data.holdingsAsOf = { ...data.holdingsAsOf };
      return invoke('import:activity', a);
    },
    clearTrades: () => invoke('trades:clear'),
    stockInfo: (s) => invoke('info:get', s),
    zacks: (s,epsOnly=false) => invoke('zacks:get', s,epsOnly),
    earnings: () => invoke('earnings:get'),
    fetchChart: (sym, range) => invoke('chart:fetch', sym, range),
    setAlpaca: (id, secret) => invoke('alpaca:set', { id, secret }),
    fetchOvernight: (s) => invoke('overnight:fetch', s),
    overnightBars: (s, since, tf) => invoke('overnight:bars', s, since, tf),
    discordLink: (code) => invoke('discord:link', code),
    discordUnlink: () => invoke('discord:unlink'),
    notify: (title, body) => { nativeCall('notify', { title, body }); },
    version: async () => 'v' + (await nativeCall('version')) + ' (screens __VERSION__)',
    checkUpdates: () => { nativeCall('checkUpdates'); },
    kvGet: (k) => nativeCall('kvGet', { key: String(k) }).then(v => v == null ? null : JSON.parse(v)).catch(() => null),
    kvSet: (k, v) => nativeCall('kvSet', { key: String(k), value: JSON.stringify(v) }),
    setBot: async () => ({}), botStatus: async () => ({ state: 'off' }),
    setBounds() {}, getBounds: async () => ({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }),
    setEditing() {}, openMenu() { send('ui:edit'); }, hide() {}, quit() {},
    on(ch, fn) { handlers[ch] = fn; }
  };
  ready = boot();
  window.widget = api;
  window.__mmNative = { send };   // the native app can push events (e.g. ui:edit)
  document.documentElement.classList.add('mobile', 'ios-app');
})();
