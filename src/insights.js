// UI for the portfolio tools, shared by Electron and the native iPhone web view.
// Loaded before renderer.js. All host access goes through its existing bridge.
const Insights = (() => {
  'use strict';
  const dayMs = 86400000;
  const money = n => n == null ? '—' : fmtMoney(n);
  const percent = n => Number.isFinite(n) ? (n*100).toFixed(2) + '%' : '—';
  const dateLabel = (d, year=false) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US',
    {month:'short', day:'numeric', year:year?'numeric':undefined, timeZone:'UTC'});
  const monthLabel = (d, short=false) => new Date(d + '-01T12:00:00Z').toLocaleDateString('en-US',
    {month:short?'short':'long', year:short?undefined:'numeric', timeZone:'UTC'});
  const note = (t, kind='') => `<p class="caption ${kind}">${t}</p>`;
  const heading = (name,right='') => `<div class="ins-heading"><b>${name}</b><span>${right}</span></div>`;
  const badge = (label,value,color='') => `<div><span>${label}</span><b class="${color}">${value}</b></div>`;
  const metric = (...items) => `<div class="readouts">${items.join('')}</div>`;
  const switcher = (name, labels, selected) => `<div class="seg sm switcher">${Object.entries(labels).map(([v,label]) =>
    `<button data-${name}="${v}" aria-pressed="${selected===v}" class="${selected===v?'on':''}">${label}</button>`).join('')}</div>`;
  const benchSymbol = () => MM.ticker(store.benchmark) || 'SPY';
  const scope = () => store.insightScope === 'acct' && !isWatchTab() ? store.activeAccount : 'total';
  const tool = () => ['income','risk','scenario'].includes(store.insightTab) ? store.insightTab : 'impact';
  const scopedHoldings = () => scope() === 'total' ? allHoldings() : holdings();
  const scopedPayouts = () => (store.dividends || []).filter(t=>scope()==='total' || t.a===scope());
  const warnings = s => (s.missing.length ? note(`Incomplete USD prices · ${esc(s.missing.join(', '))} excluded.`,'warn') : '') +
    (s.cached.length ? note(`Last known prices · ${esc(s.cached.join(', '))}`,'warn') : '');
  const eventNames = {B:'Buy',S:'Sell',D:'Payout',R:'Reinvestment'};
  let period = '3m', incomeMode = 'future', monthIndex = null, scenarioSym = '*', scenarioMove = -5;
  let riskKey = '', riskTime = 0, riskSerial = 0, compareSerial = 0;
  let viewKey = '', patchID = 0;
  async function save(patch) {
    const id = ++patchID;
    const updated = await api.setStore(patch);
    if (id !== patchID) return;
    store = updated;
    render();
  }
  function impact(s) {
    if (!s.rows.length) return note('Waiting for prices to calculate today’s changes.') + warnings(s);
    const largest = Math.max(...s.rows.map(r=>Math.abs(r.delta))) || 1;
    const ups = s.rows.filter(r=>r.delta>0).length, downs = s.rows.filter(r=>r.delta<0).length;
    const total = s.gains+s.losses;
    return heading('Today’s impact', `<span class="up">${ups} up</span> &nbsp; <span class="down">${downs} down</span>`) +
      metric(badge('Gainers',fmtSigned(s.gains),'up'),badge('Decliners',fmtSigned(s.losses),'down'),badge(s.missing.length?'Subtotal':'Net change',fmtSigned(total),cls(total))) +
      warnings(s) + `<div class="impact-label"><span>Holding</span><span>Daily dollar change</span><span>Impact¹</span></div>` +
      s.rows.map(r=>`<button class="driver tap" data-sym="${esc(r.sym)}">
        <span><b>${esc(r.sym)}</b><small class="${cls(r.move)}">${fmtPct(r.move)}</small></span>
        <span class="diverge"><i class="${cls(r.delta)}" style="width:${Math.abs(r.delta)/largest*49}%"></i></span>
        <span><b class="${cls(r.delta)}">${fmtSigned(r.delta)}</b><small>${r.impact>0?'+':''}${(r.impact*100).toFixed(2)} pp</small></span>
      </button>`).join('') +
      note('¹ Each holding’s dollar move divided by the previous value of the priced holdings, in percentage points. Uses current shares and regular session prices.');
  }
  function income() {
    const info = {...(store.infoCache || {}), ...infoMap};
    const data = MM.income(scopedHoldings(), scopedPayouts(), info, etDate());
    const cached = data.rates.filter(x=>info[x.sym]?.cachedAt).map(x=>x.sym);
    const projected = incomeMode === 'future', series = projected ? data.future : data.past;
    const max = Math.max(.01,...series.map(m=>m.value));
    const received = data.past.reduce((n,m)=>n+m.value,0);
    const selected = monthIndex ?? Math.max(0, series.findIndex(m=>m.value>0));
    const month = series[selected], count = data.rates.length, total = data.uncovered.length + count;
    const chart = `<div class="month-bars">${series.map((m,i)=>`<button data-month="${i}" class="${selected===i?'on':''}" aria-pressed="${selected===i}"
        title="${monthLabel(m.month)} · ${money(m.value)}" aria-label="${monthLabel(m.month)}, ${money(m.value)}">
        <i style="--h:${100*m.value/max}%"></i><span>${monthLabel(m.month,true).slice(0,1)}</span></button>`).join('')}</div>`;
    const lines = month.payments.map(p=>`<div class="ins-line"><b>${esc(p.sym)}</b><span>${p.date?dateLabel(p.date)+' · ':''}${esc(p.kind)}</span><b>${money(p.value)}</b></div>`).join('');
    return heading('Dividend income',`${count} of ${total} with rates`) +
      metric(badge('Est. yearly',money(count?data.annual:null),'mint'),badge('Monthly avg.',money(count?data.annual/12:null)),badge('Received¹',money(scopedPayouts().length?received:null))) +
      (cached.length ? note('Using last known dividend rates for '+esc(cached.join(', '))+'.','warn') : '') +
      switcher('income',{future:'Next 12 months',past:'Received'},incomeMode) +
      (series.some(m=>m.value) ? chart + heading(monthLabel(month.month),`${projected?'Est. ':''}${money(month.value)}`) +
        (lines || note(projected?'No projected payouts for this month.':'No receipts imported for this month.')) :
        note(projected?'A monthly forecast needs a current annual rate and at least two payment months in your imported history.':'Import Fidelity activity to see payouts by month.')) +
      (projected && data.annual ? note(`${money(data.allocated)} allocated using payment months in your history. ${data.allocated + .005 < data.annual ? money(data.annual-data.allocated)+' lacks a payment pattern. ':''}Estimates use today’s shares and annual rates. Dates and amounts can change.`) : '') +
      (data.up.length ? heading('Upcoming payouts','At current shares') + data.up.map(u=>`<div class="ins-line">
        <b>${esc(u.sym)}</b><span>${u.ex?'Ex '+dateLabel(u.ex):''}${u.pay?' · Pays '+dateLabel(u.pay):''}</span><b>~${money(u.value)}</b></div>`).join('') +
        note('Eligibility depends on holdings before the ex-dividend date.') : '') +
      (count ? heading('Annual estimates') + data.rates.map(r=>`<button class="ins-line tap" data-sym="${esc(r.sym)}"><b>${esc(r.sym)}</b><span>${r.mapped?'':'Timing unknown'}</span><b>${money(r.yearly)}</b></button>`).join('') : '') +
      (data.uncovered.length ? note(`No annual rate available for ${esc(data.uncovered.join(', '))}. These holdings are excluded from estimates.`) : '') +
      note('¹ Imported payouts for this month and the previous 11 months, including reinvested income and distributions. Missing months may reflect incomplete imports.');
  }
  function scenario(s) {
    if (!s.rows.length || s.missing.length) return heading('What if') + warnings(s) + note('This calculator needs a regular-session USD price for every holding.');
    if (scenarioSym!=='*' && !s.rows.some(r=>r.sym===scenarioSym)) scenarioSym='*';
    const options = [...s.rows].sort((a,b)=>b.value-a.value);
    return heading('What if','Hypothetical price change') + warnings(s) +
      `<div class="shock-controls"><select id="shockSymbol" aria-label="Holding to simulate">
        <option value="*">All holdings</option>
        ${options.map(r=>`<option value="${esc(r.sym)}" ${r.sym===scenarioSym?'selected':''}>${esc(r.sym)} · ${percent(r.weight)}</option>`).join('')}
      </select><output id="shockMove"></output></div>
      <input type="range" id="shockSlider" min="-50" max="50" step="0.5" aria-label="Simulated move in percent" value="${scenarioMove}">
      <div class="shock-jumps">${[-20,-10,-5,0,5,10,20].map(n=>`<button data-move="${n}">${n===0?'Reset':(n>0?'+':'')+n+'%'}</button>`).join('')}</div>
      <div id="shockResult" aria-live="polite"></div>` +
      note('Uses regular-session prices. All other positions stay flat. No trades, alerts or saved holdings change.');
  }
  function updateShock() {
    const slider = $('shockSlider');
    if (!slider) return;
    const s = MM.summarize(scopedHoldings(),quotes,errors);
    const result = MM.shock(s, scenarioSym, scenarioMove);
    if (!result) return;
    const c = cls(result.change);
    $('shockMove').textContent = fmtPct(scenarioMove/100);
    $('shockMove').className = c;
    slider.style.setProperty('--move', (50+scenarioMove)+'%');
    $('shockResult').innerHTML = `<div class="shock-total"><span>Simulated balance</span><b>${money(result.future)}</b>
      <small class="${c}">${fmtSigned(result.change)} &nbsp; (${fmtPct(result.fraction)})</small></div>` +
      metric(badge('Current balance',money(s.total)),badge('Exposed',percent(result.weight)));
  }
  function drawdown(result) {
    const min = Math.min(-.001,result.worst);
    const points = result.draw.map((v,i)=>`${(i/result.n*320).toFixed(2)},${(v/min*52+4).toFixed(2)}`).join(' ');
    return `<svg class="drawdown" viewBox="0 0 320 60" preserveAspectRatio="none" aria-label="Declines from previous high">
      <defs><linearGradient id="riskFill" x1="0" y1="0" x2="0" y2="1"><stop stop-color="var(--red)" stop-opacity=".02"/><stop offset="1" stop-color="var(--red)" stop-opacity=".35"/></linearGradient></defs>
      <polygon points="0,4 ${points} 320,4" fill="url(#riskFill)"/><path d="M0 4H320" stroke="var(--line)"/>
      <polyline points="${points}" stroke="var(--red)" stroke-width="1.6" stroke-linejoin="round" fill="none"/></svg>`;
  }
  // The quote loop never waits for fundamentals. Only the Risk view requests
  // missing earnings, once per symbol, with at most three requests in flight.
  const earningsCache=new Map(), pendingEPS=new Set();
  function showPortfolioPE() {
    const el=$('peCard');
    if (!el || currentView()!=='insights' || tool()!=='risk') return;
    const list=allHoldings(), stats=Object.create(null), now=Date.now();
    const symbols=new Set(list.map(h=>h.symbol));
    let loading=false;
    for (const symbol of symbols) {
      const q=quotes[symbol];
      if (!q || (q.currency && q.currency!=='USD') || ['ETF','MUTUALFUND'].includes(q.instrumentType)) continue;
      const cached=earningsCache.get(symbol);
      const detail=zacksMap[symbol] || store.zacksCache?.[symbol];
      if ((Number.isFinite(detail?.eps) || Number.isFinite(detail?.fpe)) && now-detail.at<21600000) stats[symbol]=detail;
      else if (cached && now<cached.until) stats[symbol]=cached;
      else if (api.zacks) {
        loading=true;
        if (pendingEPS.has(symbol) || pendingEPS.size>=3) continue;
        pendingEPS.add(symbol);
        Promise.resolve().then(()=>api.zacks(symbol,true)).catch(()=>null).then(z=>{
          pendingEPS.delete(symbol);
          const {eps,fpe}=z || {};
          const received=Number.isFinite(eps) || Number.isFinite(fpe);
          earningsCache.set(symbol,{eps,fpe,until:Date.now()+(received?21600000:300000)});
          showPortfolioPE();
        });
      }
    }
    for (const [id,basis] of [['pe','trailing'],['fpe','forward']]) {
      const r=MM.weightedPE(list,quotes,stats,errors,basis);
      const pct=r.coverage==null?'0%':(100*r.coverage).toFixed(1)+'%';
      const forward=basis==='forward';
      const label=loading?'Loading earnings…':r.ratio==null?(forward?'No eligible estimates':'No eligible earnings'):
        pct+(r.missing.length?' of priced value':' of portfolio')+' · '+r.count+' '+(r.count===1?'stock':'stocks');
      $(id+'Value').textContent=loading?'…':r.ratio==null?'—':r.ratio.toFixed(2)+'×';
      $(id+'Coverage').textContent=label+(r.cached?' · cached prices':'');
      $(id+'Bar').style.width=loading?'0%':pct;
      const method=forward ?
        'Uses the Zacks forward P/E for each stock, based on estimated earnings for its current fiscal year (F1). Estimates can change.' :
        "Uses each stock’s price divided by reported earnings per share.";
      $(id+'Details').textContent=method+
        ' Weighted by position value across both accounts. Funds and stocks without a positive '+(forward?'forward P/E':'P/E')+' are excluded.'+
        (!loading && r.excluded.length?' Excluded: '+r.excluded.join(', ')+'.':'')+
        (r.missing.length?' Missing USD prices: '+r.missing.join(', ')+'.':'');
    }
  }
  function peCard(id,title) {
    return `<details id="${id}Card" class="peCard"><summary>
      <span class="peTitle">${title} <small>Both accounts</small></span><strong id="${id}Value">…</strong>
      <span id="${id}Coverage" class="peCoverage"></span><span class="peTrack"><i id="${id}Bar"></i></span>
    </summary><p id="${id}Details"></p></details>`;
  }
  async function loadRisk() {
    const ref = benchSymbol(), account = scope(), shares = {};
    for (const h of scopedHoldings()) shares[h.symbol] = (shares[h.symbol] || 0) + Number(h.shares);
    const key = JSON.stringify([account,ref,period,shares,etDate(),tradesFor(account).map(t=>[t.sym,t.d,t.qty,t.price,t.amt,t.act])]);
    if (riskKey===key && Date.now()-riskTime < 15*60000 && $('riskReadout')) {showPortfolioPE();return;}
    const serial = ++riskSerial;
    riskKey=key; riskTime=Date.now();
    const body = $('toolBody');
    body.innerHTML = heading('Portfolio risk',switcher('period',{'3m':'3M','1y':'1Y'},period)) +
      peCard('pe','Weighted P/E') + peCard('fpe','Weighted forward P/E') +
      `<div class="ins-line"><span>Price benchmark</span><button data-bench class="token">${esc(ref)} ▾</button></div>
      <div id="riskReadout" role="status">${note('Matching daily closing prices…')}</div>`;
    showPortfolioPE();
    const target = $('riskReadout'), valid = () => serial===riskSerial && target.isConnected && tool()==='risk' && currentView()==='insights';
    const sinceTime = Date.now() - (period==='3m'?92:366)*dayMs;
    const held = sharesOverTime(account,shares);
    const syms = held.syms(sinceTime);
    const failed = msg => {
      if (valid()) target.innerHTML = note(msg) + '<button class="link-btn" data-retry>Try again</button>';
    };
    try {
      const load = async sym => {
        const d = await getChart(sym,'py1',3600000);
        if (d.currency && d.currency!=='USD' && syms.includes(sym)) throw new Error('USD prices needed');
        return d.points;
      };
      const [lines, benchmark] = await Promise.all([
        Promise.all(syms.map(async sym=>({sym,points:await load(sym)}))),load(ref)
      ]);
      if (!valid()) return;
      const r = MM.riskSeries(lines,benchmark,held.at,pts=>flowAdjust(account,pts),etDate(new Date(sinceTime)),etDate());
      if (r.n < 20 || r.vol == null) return failed(`Only ${r.n} consecutive daily returns matched. At least 20 are needed. Check your activity, or choose a longer range or a different benchmark.`);
      target.innerHTML = metric(badge('Beta', r.beta==null?'—':r.beta.toFixed(2),'violet'),badge('Correlation',r.corr==null?'—':r.corr.toFixed(2)),badge('Volatility',percent(r.vol))) +
        heading('Largest drawdown',`<b class="down">${percent(r.worst)}</b>`) + drawdown(r) +
        `<div class="risk-dates"><span>${dateLabel(r.from,true)}</span><span>${dateLabel(r.to,true)}</span></div>` +
        note(`${r.n} matched daily returns vs. ${esc(ref)}. ${r.possible > r.n?'The chart starts after the last gap. ':''}${tradesFor(account).length?'Share counts use imported activity. Missing trades can affect results.':'Estimated using today’s holdings. Import activity for historical share counts.'}`) +
        note('Beta measures sensitivity to the benchmark. Correlation measures how closely the two move together. Volatility is annualized. Drawdown tracks losses from each previous high. Based on closing prices, excluding today.');
    } catch { failed('Daily USD prices are unavailable for one or more holdings, or the benchmark is missing.'); }
  }
  function renderTool() {
    const account = scope(), which = tool(), key = which+'|'+account;
    const el = $('toolBody');
    if (viewKey!==key) { viewKey=key; riskKey=''; monthIndex=null; el.innerHTML=''; }
    document.querySelectorAll('#toolTabs button').forEach(b=>{
      b.classList.toggle('on',b.dataset.tool===which);
      b.setAttribute('aria-pressed',String(b.dataset.tool===which));
    });
    const label = account==='total'?'Both':account==='roth'?'Roth':'Indiv.';
    $('scopeBtn').textContent=label+' ⇄';
    $('scopeBtn').setAttribute('aria-label', 'Showing '+ (account==='total'?'both accounts':ACCT_LABEL[account]) +
      '. Switch to '+(account==='total'?ACCT_LABEL[store.activeAccount]:'both accounts'));
    if (!scopedHoldings().length && which!=='income') {
      el.innerHTML = note('No holdings in this account. Switch to both accounts or add a stock.');
      riskKey='';
      return;
    }
    if (which==='risk') { loadRisk(); return; }
    if (which==='scenario' && el.contains(document.activeElement) && $('shockSlider') && !scopedHoldings().some(h=>errors[h.symbol]) && !$('toolBody').querySelector('.warn') && !MM.summarize(scopedHoldings(),quotes,errors).missing.length) { updateShock(); return; }
    const s = MM.summarize(scopedHoldings(),quotes,errors);
    const html = which==='impact' ? impact(s) : which==='income' ? income() : scenario(s);
    if (el._previous !== html || !el.firstChild) {
      const focus = el.contains(document.activeElement) ? [...el.querySelectorAll('button,select,input')].indexOf(document.activeElement) : -1;
      el.innerHTML=html;
      el._previous=html;
      if (focus>=0) el.querySelectorAll('button,select,input')[focus]?.focus({preventScroll:true});
    }
    if (which==='scenario') updateShock();
  }
  function openComparison() {
    const dlg = $('compareDialog');
    const selected = benchSymbol();
    $('comparePresets').innerHTML = ['SPY','QQQ','DIA','IWM','VOO'].map(sym=>
      `<button data-ref="${sym}" class="${sym===selected?'on':''}">${sym}</button>`).join('');
    $('compareInput').value = selected;
    $('compareMsg').textContent = '';
    $('compareOff').hidden = store.showBench===false || currentView()!=='list';
    dlg.showModal();
    $('compareInput').select();
  }
  async function chooseBenchmark(value) {
    const id = ++compareSerial;
    const sym = MM.ticker(value);
    const msg = $('compareMsg');
    if (!sym) { msg.textContent='Enter a ticker such as QQQ or BRK-B.'; return; }
    msg.textContent=`Checking ${sym}…`;
    try {
      const data = await getChart(sym,'py1',3600000);
      if (id!==compareSerial || !$('compareDialog').open) return;
      if (!data?.points?.some(p=>p.v>0)) throw new Error();
      $('compareDialog').close();
      await save({benchmark:sym,showBench:true});
    } catch {
      if (id===compareSerial) msg.textContent=`No prices for ${sym}. Check the symbol or connection.`;
    }
  }
  function showEvents(events, title='Fidelity activity') {
    $('eventsTitle').textContent = title;
    $('eventBody').innerHTML = [...events].reverse().map(e=>{
      const name = e.type==='D' ? (e.kind || 'Payout') : eventNames[e.type];
      const amount = e.type==='D' ? money(e.amt) : `${Math.abs(e.qty)} sh${e.price ? ' × '+money(e.price):''}`;
      return `<div class="event-line"><span class="pin pin-${e.type}">${e.type}</span>
        <div><b>${esc(e.sym)} · ${esc(name)}</b><small>${dateLabel(e.d,true)} · ${esc(ACCT_LABEL[e.a]||'Account')}</small></div>
        <b>${amount}</b></div>`;
    }).join('') + note('Fidelity exports give activity dates. Marker positions do not show execution times.');
    $('eventsDialog').showModal();
  }
  function addMarkers(el, pts, xAt, width, events, weekly=false) {
    if (!events?.length || !pts.length || store.showMarkers===false) return;
    const groups = MM.clusters(pts, events, xAt, width, weekly);
    if (!groups.length) return;
    const rail = document.createElement('div');
    rail.className = 'marker-rail';
    for (const g of groups) {
      const b=document.createElement('button');
      const type=g.items[0].type, same=g.items.every(e=>e.type===type);
      b.className = 'pin pin-'+(same?type:'group');
      b.style.left = (g.x/width*100)+'%';
      b.textContent = g.items.length===1?type:g.items.length>99?'99+':g.items.length;
      b.title = g.items.length===1 ? `${eventNames[type]} · ${g.items[0].sym} · ${dateLabel(g.items[0].d,true)}` : `View ${g.items.length} transactions`;
      b.setAttribute('aria-label',b.title);
      b.onclick = ()=>showEvents(g.items);
      rail.appendChild(b);
    }
    el.appendChild(rail);
  }
  function detailActivity(sym,pts,weekly) {
    const slot=$('dActivity');
    slot.innerHTML='';
    const items = MM.events(store.trades||[],store.dividends||[],sym);
    if (!items.length || !pts.length || store.showMarkers===false) return [];
    const visible = MM.clusters(pts,items,i=>i,300,weekly).flatMap(g=>g.items);
    if (visible.length) {
      slot.innerHTML = `<button id="allActivity">${[...new Set(visible.map(t=>t.type))].map(t=>`<span class="key-${t}">${eventNames[t]}</span>`).join('')}<b>${visible.length} event${visible.length===1?'':'s'} ›</b></button>`;
      $('allActivity').onclick=()=>showEvents(visible,sym+' activity');
    }
    return visible;
  }
  function init() {
    $('compareBtn').onclick = openComparison;
    $('comparePresets').onclick = e=> { if (e.target.dataset.ref) chooseBenchmark(e.target.dataset.ref); };
    $('compareForm').onsubmit = e=>{ e.preventDefault(); chooseBenchmark($('compareInput').value); };
    $('compareOff').onclick = ()=>{ $('compareDialog').close(); save({showBench:false}); };
    $('compareDialog').onclose = ()=>{ compareSerial++; };
    document.querySelectorAll('.sheet').forEach(d=>{
      d.querySelector('.sheet-close').onclick=()=>d.close();
      d.onclick=e=>{ if (e.target===d) {
        const r=d.getBoundingClientRect();
        if (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) d.close();
      }};
    });
    $('scopeBtn').onclick = ()=>save({insightScope:scope()==='total'?'acct':'total'});
    $('toolTabs').onclick = e=> { if(e.target.dataset.tool) save({insightTab:e.target.dataset.tool}); };
    $('toolBody').onclick = e=>{
      const b = e.target.closest('button');
      if (!b) return;
      if (b.hasAttribute('data-bench')) { openComparison(); return; }
      if (b.hasAttribute('data-retry')) { riskKey=''; renderTool(); return; }
      if (b.dataset.period) period=b.dataset.period;
      else if (b.dataset.income) { incomeMode=b.dataset.income; monthIndex=null; }
      else if (b.dataset.month!=null) monthIndex=+b.dataset.month;
      else if (b.dataset.move!=null) { $('shockSlider').value=scenarioMove=+b.dataset.move; updateShock(); return; }
      else return;
      renderTool();
    };
    $('toolBody').onchange = e=> { if (e.target.id==='shockSymbol') {scenarioSym=e.target.value; updateShock();} };
    $('toolBody').oninput = e=> { if (e.target.id==='shockSlider') {scenarioMove=+e.target.value; updateShock();} };
    $('sortList').onchange = e=>save({listOrder:e.target.value});
    $('status').onclick=()=>{ if (!fetching) refresh(); };
  }
  function order(a,b) {
    const x = a.s, y = b.s;
    if (store.listOrder==='alpha') return a.h.symbol.localeCompare(b.h.symbol);
    if (!x || !y) return Number(!!y)-Number(!!x);
    switch (store.listOrder) {
      case 'best': return y.dayPct-x.dayPct;
      case 'worst': return x.dayPct-y.dayPct;
      case 'impact': return Math.abs(y.dayGain)-Math.abs(x.dayGain);
      default: return isWatchTab()?y.dayPct-x.dayPct:y.value-x.value;
    }
  }
  return { init, render:renderTool, benchSymbol, addMarkers, detailActivity, order, reset:()=>{viewKey='';riskKey='';riskSerial++;} };
})();

