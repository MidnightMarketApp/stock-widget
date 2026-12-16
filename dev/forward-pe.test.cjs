'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const MM=require('../src/metrics.js');
const items=[{symbol:'A',shares:1},{symbol:'B',shares:.5},{symbol:'A',shares:2}];
const quotes={A:{price:100},B:{price:200}};
const stats={A:{eps:4,fpe:12},B:{eps:2,fpe:40}};
const forward=(h,q,s,e={})=>MM.weightedPE(h,q,s,e,'forward');
test('combined weights merge duplicate symbols and keep fractional shares',()=>{
  const r=forward(items,quotes,stats);
  assert.equal(r.ratio,19);assert.equal(r.coverage,1);assert.equal(r.count,2);
  assert.equal(MM.weightedPE(items,quotes,stats).ratio,43.75);
});
test('stocks qualify independently for forward and trailing P/E',()=>{
  const s={A:{eps:4,fpe:null},B:{eps:-2,fpe:40}};
  const r=forward(items,quotes,s);
  assert.equal(r.ratio,40);assert.equal(r.coverage,.25);assert.deepEqual(r.excluded,['A']);
  assert.equal(MM.weightedPE(items,quotes,s).ratio,25);
});
test('positive multiples only, no fallback to reported earnings',()=>{
  for(const fpe of [0,-4,NaN,Infinity,undefined,null,'N/A']) {
    const r=forward(items,quotes,{A:{eps:4,fpe}});
    assert.equal(r.ratio,null);assert.equal(r.coverage,0);
  }
});
test('stale quotes, funds and missing USD data are identified separately',()=>{
  const extra=['D','E','F'].map(symbol=>({symbol,shares:1}));
  const r=forward(items.concat(extra),{...quotes,D:{price:20,instrumentType:'ETF'},E:{price:80,instrumentType:'MUTUALFUND'},F:{price:90,currency:'EUR'}},
    {...stats,D:{fpe:100},E:{fpe:5}},{A:true});
  assert.equal(r.ratio,19);assert.equal(r.coverage,.8);assert.equal(r.cached,true);
  assert.deepEqual(r.excluded,['D','E']);assert.deepEqual(r.missing,['F']);
});
test('live weights move without treating an F1 multiple as EPS',()=>{
  const q={...quotes,B:{price:200,extPrice:600,session:'post'}};
  assert.equal(forward(items,q,stats).ratio,26);
  assert.equal(forward([],{},{}).ratio,null);
});
