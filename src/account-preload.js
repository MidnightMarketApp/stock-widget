const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('widget', {
  account: (op,p) => ipcRenderer.invoke('mm:account',op,p),
  getStore: () => ipcRenderer.invoke('store:get'),
  setStore: (patch) => ipcRenderer.invoke('store:set', patch),
  fetchQuotes: (symbols) => ipcRenderer.invoke('quotes:fetch', symbols),
  importFidelity: () => ipcRenderer.invoke('import:fidelity'),
  importActivity: (acct) => ipcRenderer.invoke('import:activity', acct),
  clearTrades: () => ipcRenderer.invoke('trades:clear'),
  stockInfo: (syms) => ipcRenderer.invoke('info:get', syms),
  zacks: (sym,epsOnly=false) => ipcRenderer.invoke('zacks:get', sym,epsOnly),
  earnings: () => ipcRenderer.invoke('earnings:get'),
  fetchChart: (symbol, range) => ipcRenderer.invoke('chart:fetch', symbol, range),
  setAlpaca: (id, secret) => ipcRenderer.invoke('alpaca:set', { id, secret }),
  fetchOvernight: (symbols) => ipcRenderer.invoke('overnight:fetch', symbols),
  overnightBars: (symbols, sinceMs, timeframe) => ipcRenderer.invoke('overnight:bars', symbols, sinceMs, timeframe),
  setBot: (o) => ipcRenderer.invoke('bot:set', o),
  botStatus: () => ipcRenderer.invoke('bot:status'),
  discordLink: (code) => ipcRenderer.invoke('discord:link', code),
  reportProblem: (text) => ipcRenderer.invoke('discord:report', text),
  logError: (msg) => ipcRenderer.send('log:error', String(msg).slice(0, 300)),
  discordUnlink: () => ipcRenderer.invoke('discord:unlink'),
  notify: (title, body) => ipcRenderer.send('notify', { title, body }),
  setBounds: (b) => ipcRenderer.send('win:setBounds', b),
  getBounds: () => ipcRenderer.invoke('win:getBounds'),
  setEditing: (v) => ipcRenderer.send('ui:editing', v),
  openMenu: () => ipcRenderer.send('win:menu'),
  version: () => ipcRenderer.invoke('app:version'),
  kvGet: (k) => ipcRenderer.invoke('kv:get', k),
  kvSet: (k, v) => ipcRenderer.invoke('kv:set', k, v),
  checkUpdates: () => ipcRenderer.send('app:checkUpdates'),
  hide: () => ipcRenderer.send('win:hide'),
  quit: () => ipcRenderer.send('app:quit'),
  on: (channel, fn) => {
    const allowed = ['ui:edit', 'ui:refresh', 'ui:preset', 'ui:settings', 'ui:account', 'ui:toast', 'ui:imported', 'ui:chart-history', 'ui:bot'];
    if (allowed.includes(channel)) ipcRenderer.on(channel, (_e, payload) => fn(payload));
  }
});
