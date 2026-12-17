// Mobile bridge: gives the desktop renderer the same `window.widget` API,
// backed by the Scriptable app (which polls __bridgeDrain and answers via __bridgeResolve).
(function () {
  let seq = 0;
  const pending = {}, queue = [], handlers = {};
  window.__bridgeDrain = () => JSON.stringify(queue.splice(0));
  window.__bridgeResolve = (id, json) => {
    const p = pending[id];
    if (!p) return;
    delete pending[id];
    let v = null;
    try { v = JSON.parse(json); } catch (e) {}
    if (v && v.__error) p.reject(new Error(v.__error)); else p.resolve(v);
  };
  const call = (type, extra) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending[id] = { resolve, reject };
    queue.push(Object.assign({ id, type }, extra || {}));
  });

  let store = window.__INIT || { accounts: { individual: [], roth: [] }, watchlist: [], alerts: [], history: [], activeAccount: 'individual', refreshSeconds: 2, displayMode: 0, theme: 'oled' };

  window.widget = {
    getStore: async () => store,
    setStore: async (patch) => { if('pcRange' in patch||'chartScope' in patch)patch={...patch,chartViewAt:Date.now()}; store = Object.assign({}, store, patch); call('save', { store }); return store; },
    fetchQuotes: (symbols) => call('quotes', { symbols }),
    zacks: symbol => call('eps', {symbol}),
    importFidelity: () => call('import'),
    fetchChart: (symbol, range) => call('chart', { symbol, range }),
    setAlpaca: async (id, secret) => { store = await call('alpacaSet', { id, secret }); return store; },
    fetchOvernight: (symbols) => call('overnight', { symbols }),
    kvGet: (key) => call('kvGet', { key }),
    kvSet: (key, value) => call('kvSet', { key, value }),
    discordLink: async (code) => { const r = await call('discordLink', { code }); if (r && r.store) store = r.store; return r; },
    discordUnlink: async () => { store = await call('discordUnlink'); return store; },
    notify: (title, body) => { call('notify', { title, body }); },
    setBounds() {},
    getBounds: async () => ({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }),
    setEditing() {},
    openMenu() { if (handlers['ui:edit']) handlers['ui:edit'](); },
    hide() {}, quit() {},
    on(channel, fn) { handlers[channel] = fn; }
  };
  document.documentElement.classList.add('mobile');
  const api=window.widget,chartStore=()=>store;
  let identity=null;
  const chartGrant=()=>window.__licensePaused()||document.hidden?null:identity;
  const chartHostCall=(op,args)=>call(op,args);
  const chartApply=async view=>{
    if(!chartGrant())throw Error('locked');
    if(view&&view.chartViewAt>=(store.chartViewAt||0)){
      store={...store,...view};await call('save',{store});
    }
    handlers['ui:chart-history']?.({pcRange:store.pcRange,chartScope:store.chartScope});
  };
  const refreshGrant=async()=>{try{identity=await call('chartGrant')}catch{identity=null}};
  setInterval(refreshGrant,60000);
  void refreshGrant().then(()=>{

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

  });

})();
