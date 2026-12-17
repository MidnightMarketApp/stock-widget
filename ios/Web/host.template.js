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

const sendNative = (op,args) => window.webkit.messageHandlers.native.postMessage({op,...args});
const screen = document.documentElement, el = id => document.getElementById(id);
const rpc = makeRpc(portalConfig,(url,options) => window.fetch(url,options));
const ownerKey = 'mm-license-owner';
let legacySession = null;
const legacyStore = {
  owner: () => sendNative('kvGet',{key:ownerKey}),
  get: () => legacySession,
  async save(session) {
    if (await sendNative('kvSet',{key:ownerKey,value:session.uid}) !== true ||
        await this.owner() !== session.uid) throw Error('locked');
    legacySession = session;
  }
};
function randomSession() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2,'0')).join('');
}
async function authorization(inputs) {
  // Existing installs use the browser's fixed, redirect-rejecting transport.
  // Only the owner ID persists. A restart requires another Discord code.
  try {
    const reply = await sendNative('license',inputs || {});
    return validateGrant(reply);
  } catch (e) {
    if (!String(e).includes('unknown op license')) throw e;
    return await checkSession(legacyStore,rpc,'iPhone',randomSession,inputs);
  }
}
let verifiedChart = null;
let deadline = 0, started = false, checking = false, refreshTimer, expireTimer, held = false;
const current = () => !held && deadline > Date.now();
function curtain(error) {
  screen.classList.add('mm-locked');
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  el('mmLicenseMessage').textContent = error ? licenseMessage[error] : 'Checking your license…';
  el('mmLicenseForm').hidden = !error;
  el('mmLicenseRetry').hidden = error !== 'unavailable' && error !== 'storage';
}
function lock(error) {
  clearTimeout(refreshTimer);
  clearTimeout(expireTimer);
  deadline = 0;
  curtain(error);
}
async function verify(inputs) {
  if (checking || document.hidden) return;
  checking = true;
  if (!current() || held) curtain();
  let result, initialStore;
  try { result = await authorization(inputs); }
  catch (e) { result = {error:'unavailable'}; }
  if (!result.error && !started && !document.hidden) {
    // Keep the gate in place until the owner's portfolio loads. An unreadable
    // store must never be treated as an empty first launch.
    try {
      const raw = await sendNative('load');
      initialStore = raw == null ? null : JSON.parse(raw);
      if (raw != null && (!initialStore || typeof initialStore !== 'object' || Array.isArray(initialStore))) throw Error('storage');
    } catch (e) { result = {error:'storage'}; }
  }
  checking = false;
  if (!result.error && result.until <= Date.now()) result = {error:'denied'};
  if (result.error) {
    lock(result.error);
    return;
  }
  clearTimeout(refreshTimer);
  clearTimeout(expireTimer);
  verifiedChart = result;
  deadline = Math.min(Date.now()+90000,result.until);
  held = document.hidden;
  expireTimer = setTimeout(() => lock('denied'), Math.max(0,deadline-Date.now()));
  refreshTimer = setTimeout(() => verify(),60000);
  if (held) return;
  el('mmLicenseCode').value = el('mmLicenseKey').value = '';
  screen.classList.remove('mm-locked');
  if (!started) {
    started = true;
    startPhone(initialStore);
  }
}
el('mmLicenseRetry').onclick = () => verify();
el('mmLicenseForm').onsubmit = e => {
  e.preventDefault();
  const code = cleanCode(el('mmLicenseCode').value), key = cleanCode(el('mmLicenseKey').value);
  if (!validInputs(code,key)) return curtain('invalid');
  verify({code,key});
};
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { held = true; curtain(); }
  else if (held) verify();
});
document.addEventListener('keydown', e => { if (!current()) e.stopImmediatePropagation(); },true);
window.addEventListener('offline', () => lock('unavailable'));
window.addEventListener('online', () => { if (!current()) verify(); });
verify();

/*__START_PHONE__*/
// Midnight Market for iPhone: runs the desktop app's own logic (copied from main.js at build time) inside the app,
// with a few stand-ins for desktop-only things. Talks to the native app through window.webkit.messageHandlers.native.
(function () {
  'use strict';
  const nativeCall = async (op, args) => {
    if (!current()) throw Error('License required');
    const value = await sendNative(op,args);
    if (!current()) throw Error('License required');
    return value;
  };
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
  const license = {valid:current};
  let showSetup = false;
  const widgetIPC = { handle: (ch, fn) => { ipc[ch] = fn; }, on: (ch, fn) => { ipc[ch] = fn; } };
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

  const invoke = async (ch, ...a) => {
    if (!current()) throw Error('License required');
    return ipc[ch]({}, ...a);
  };
  setInterval(() => { if (current()) syncDiscord(false).catch(() => {}); }, 30 * 60 * 1000);

  // ----- the same window.widget API the desktop preload gives the screens -----
  let ready = null;
  async function boot() {
    const saved = initialStore;
    data = { ...DEFAULTS, theme: 'oled', ...(saved || {}) };
    data.accounts = { individual: [], roth: [], ...(data.accounts || {}) };
    if (!saved) save();
  }
  const api = {
    getStore: async () => { await ready; return invoke('store:get'); },
    setStore: async (patch) => {
      await ready;
      if (!current()) throw Error('License required');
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
  const chartStore=()=>data;
  const chartGrant=()=>current()?verifiedChart:null;
  const chartHostCall=nativeCall;
  const chartApply=async view=>{
    if(!current())throw Error('locked');
    if(view&&view.chartViewAt>=(data.chartViewAt||0)){
      data={...data,...view};
      await flushSave();
    }
    send('ui:chart-history',{pcRange:data.pcRange,chartScope:data.chartScope});
  };

  /*__CHARTS__*/
  const diskGet=api.kvGet,diskSet=api.kvSet;
  let cacheWrites=Promise.resolve();
  api.kvSet=(k,v)=>{
    if(!/^(?:[a-f0-9]{12}-)?pc-samples(?:-(individual|roth))?$/.test(k))return diskSet(k,v);
    const pending=cacheWrites.then(async()=>{
      const prev=await diskGet(k);
      const scope=k.endsWith('-individual')?'individual':k.endsWith('-roth')?'roth':'total';
      const saved=chartStore();
      if(!chartGrant()||ChartCore.file(saved,scope)!==k||
         ChartCore.holdKey(saved.accounts,scope)!==ChartCore.canonical(v.key))return false;
      return diskSet(k,ChartCore.mergeCache(prev,v,Date.now()));
    });
    cacheWrites=pending.catch(()=>{});
    return pending;
  };
  if(document.createElement)phoneHistory({grant:chartGrant,read:chartStore,host:chartHostCall,
    load:k=>api.kvGet(k),write:(k,v)=>api.kvSet(k,v),apply:chartApply});

  window.__mmNative = { send };   // the native app can push events (e.g. ui:edit)
  document.documentElement.classList.add('mobile', 'ios-app');
})();
