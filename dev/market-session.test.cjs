'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const MM = require('../src/metrics.js');
const cases = [
  ['2026-12-24T01:30:00Z','overnight','night before shortened session'],
  ['2026-12-24T08:59:00Z','overnight','last overnight minute'],
  ['2026-12-24T09:00:00Z','pre','premarket begins'],
  ['2026-12-24T14:30:00Z','open','regular session begins'],
  ['2026-12-24T17:59:00Z','open','last regular minute'],
  ['2026-12-24T18:00:00Z','post','Christmas Eve 1 PM close'],
  ['2026-12-24T18:01:00Z','post','not regular after early close'],
  ['2026-12-24T22:00:00Z','closed','half-day late session ends'],
  ['2026-12-25T01:30:00Z','closed','Christmas Eve overnight canceled'],
  ['2026-12-25T06:00:00Z','closed','Christmas early overnight canceled'],
  ['2026-12-25T15:00:00Z','closed','Christmas regular closure'],
  ['2026-12-26T01:30:00Z','closed','Christmas evening before Saturday'],
  ['2026-12-28T00:59:00Z','closed','Sunday before session'],
  ['2026-12-28T01:00:00Z','overnight','Sunday evening reopening'],
  ['2026-12-28T15:00:00Z','open','normal weekday'],
  ['2026-12-28T21:00:00Z','post','ordinary 4 PM close'],
  ['2026-12-29T01:00:00Z','overnight','ordinary evening'],
  ['2027-01-01T15:00:00Z','closed','New Year closure'],
  ['2027-01-18T15:00:00Z','closed','MLK closure'],
  ['2027-01-19T01:00:00Z','overnight','holiday evening for next trading day'],
  ['2027-03-15T13:30:00Z','open','normal EDT opening'],
  ['2027-03-15T20:00:00Z','post','normal EDT closing'],
  ['2027-03-26T15:00:00Z','closed','Good Friday']
];
for (const [date,want,label] of cases) {
  test(label, () => assert.equal(MM.marketSession(Date.parse(date)),want));
}
test('countdown skips canceled Christmas overnight and weekend', () => {
  assert.equal(MM.nextOvernightMinutes(Date.parse('2026-12-25T01:30:00Z')), 3*1440-30);
});
test('countdown handles DST transition', () => {
  assert.equal(MM.nextOvernightMinutes(Date.parse('2027-03-14T00:00:00Z')), 24*60);
});
const rendererSources = [
  'src/account-renderer.js', 'src/renderer.js', 'ios/Web/index.html'
];
for (const source of rendererSources) {
  const s = fs.readFileSync(path.join(__dirname,'..',source),'utf8');
  const code = s.match(/function clockSession\(\) \{[\s\S]*?\n\}\nfunction currentSession\(\) \{[\s\S]*?\n\}/)?.[0];
  test(source + ': holiday state overrides stale quotes; no Alpaca overnight', () => {
    assert.ok(code, 'actual renderer functions are present');
    let time = Date.parse('2026-12-25T15:00:00Z');
    const c = { MM: {...MM, marketSession: () => MM.marketSession(time)}, store:{hasAlpaca:true}, quotes:{SPY:{session:'open'}} };
    vm.createContext(c); vm.runInContext(code,c);
    assert.equal(c.currentSession(),'closed');
    time=Date.parse('2026-12-24T18:01:00Z'); assert.equal(c.currentSession(),'post');
    time=Date.parse('2026-12-25T01:30:00Z'); assert.equal(c.currentSession(),'closed');
    time=Date.parse('2026-12-24T01:30:00Z'); assert.equal(c.currentSession(),'overnight');
    c.store.hasAlpaca=false; assert.equal(c.currentSession(),'closed');
  });
}
