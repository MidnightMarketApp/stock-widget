'use strict';
// Run with node --test dev/ios-holdings.test.cjs after building ios/Web.
// Load the actual iPhone script. A desktop-only test cannot detect missing
// declarations in the subset of main.js selected by ios/webbuild.py.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const html = readFileSync(join(__dirname, '../ios/Web/index.html'), 'utf8');
// The signed-in host now lives inside startPhone(); the old harness ran the
// license UI against a store-only DOM mock. Test the host after authorization,
// without invoking any real license or native networking operation.
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const begin = script.indexOf('function startPhone(initialStore) {');
const end = script.indexOf('// Shared, dependency-free portfolio calculations', begin);
assert.ok(begin >= 0 && end > begin, 'generated authorized host is present');
const host = new vm.Script(script.slice(begin + 'function startPhone(initialStore) {'.length, end));

function phone() {
  const state = {
    disk: {
      accounts: { individual: [{ symbol: 'ABC', shares: 1.25, cost: 81.5 }], roth: [] },
      watchlist: ['XYZ'], refreshSeconds: 2, holdingsAsOf: { individual: '2025-01-01' }
    },
    writes: 0, file: null, fail: false, toast: ''
  };
  async function postMessage(m) {
    if (m.op === 'load') return JSON.stringify(state.disk);
    if (m.op === 'pick') return state.file ? [{ name: 'Test.csv', text: state.file }] : [];
    if (m.op === 'save') {
      if (state.fail) throw Error('Simulated write failure');
      state.disk = JSON.parse(m.json);
      state.writes++;
      return true;
    }
    throw Error('Unexpected native operation ' + m.op);
  }
  state.launch = () => {
    const ctx = {
      initialStore: structuredClone(state.disk),
      current: () => true,
      sendNative: (op,args) => postMessage({op,...args}),
      document: { documentElement: { classList: { add() {} } } },
      // No clock advances. Done must write before control returns to the portfolio.
      setInterval() {}, setTimeout() {}, clearTimeout() {}
    };
    ctx.window = ctx;
    host.runInNewContext(ctx);
    ctx.widget.on('ui:toast', msg => { state.toast = msg; });
    return ctx.widget;
  };
  return state;
}

test('Done saves a fractional cost immediately and survives a new launch', async () => {
  const p = phone(), api = p.launch();
  const { accounts } = await api.getStore();
  const edit = structuredClone(accounts);
  edit.individual[0].cost = 72.1765;
  await api.setStore({ accounts: edit });
  assert.equal(p.writes, 1);
  const saved = await p.launch().getStore();
  assert.deepEqual(structuredClone(saved.accounts), edit);
  assert.equal(saved.refreshSeconds, 2);
  assert.deepEqual([...saved.watchlist], ['XYZ']);
});

test('Fidelity positions stay a draft until Done and persist in both accounts', async () => {
  const p = phone(), api = p.launch();
  await api.getStore();
  p.file = ['Account Name,Symbol,Quantity,Average Cost Basis',
    ...['ABC','DEF','GHI','JKL','MNO','PQR','STU','VWX'].map((s, i) =>
      [i === 7 ? 'Roth IRA' : 'Individual', s, i + 0.375, i + 10.1234].join(','))
  ].join('\n');
  const result = await api.importFidelity();
  assert.equal(p.writes, 0);
  const account = name => result.groups.find(g => g.name === name).holdings;
  await api.setStore({ accounts: { individual: account('Individual'), roth: account('Roth IRA') } });
  const { accounts } = await p.launch().getStore();
  assert.equal(accounts.individual.length, 7);
  assert.equal(accounts.roth.length, 1);
  assert.equal(accounts.roth[0].cost, 17.1234);
  assert.equal(accounts.individual[0].shares, 0.375);
});

test('new trades update the draft once, protect against stale Done, then allow deliberate edits', async () => {
  const p = phone(), api = p.launch();
  const before = await api.getStore();
  p.file = 'Run Date,Account Name,Symbol,Quantity,Price,Amount,Action\n02/02/2026,Individual,ABC,1,10,-10,YOU BOUGHT';
  const { store } = await api.importActivity('individual');
  assert.equal(before.accounts.individual[0].shares, 1.25);
  assert.equal(store.accounts.individual[0].shares, 2.25);
  await api.importActivity('individual');
  await api.setStore({ accounts: before.accounts });
  assert.equal(p.disk.accounts.individual[0].shares, 2.25);
  assert.equal(p.disk.trades.length, 1);
  await api.setStore({ accounts: before.accounts });
  assert.equal(p.disk.accounts.individual[0].shares, 1.25);
});

test('canceled and malformed position imports leave storage intact', async () => {
  const p = phone(), api = p.launch();
  await api.getStore();
  assert.equal((await api.importFidelity()).canceled, true);
  p.file = 'Not a positions file';
  assert.ok((await api.importFidelity()).error);
  assert.equal(p.writes, 0);
});

test('a rejected save leaves Done retryable and shows a message', async () => {
  const p = phone(), api = p.launch();
  const { accounts } = await api.getStore();
  const edit = structuredClone(accounts);
  edit.individual[0].cost = 13.5;
  p.fail = true;
  await assert.rejects(api.setStore({ accounts: edit }), /Simulated write failure/);
  assert.match(p.toast, /Done/);
  assert.equal(p.disk.accounts.individual[0].cost, 81.5);
  assert.equal((await api.getStore()).accounts.individual[0].cost, 81.5);
  p.fail = false;
  await api.setStore({ accounts: edit });
  assert.equal(p.disk.accounts.individual[0].cost, 13.5);
});
