'use strict';
// Shared between Electron's main process and the phone chart hosts.
// Encrypt a separate rolling series. These writes never rotate portfolio backups.
const ChartCore=(()=>{
  const scopes=['total','individual','roth'];
  const ranges=['1h','1d','1w','1m','3m','ytd','1y','5y'];
  const check=ok=>{if(!ok)throw Error('invalid_chart')};
  const encoder=new TextEncoder();
  const bytes=s=>encoder.encode(s);
  const hex=b=>Array.from(b,n=>n.toString(16).padStart(2,'0')).join('');
  const unhex=s=>Uint8Array.from(s.match(/../g),x=>parseInt(x,16));
  const str=JSON.stringify;
  const same=(a,b)=>str(a)===str(b);
  const validHex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
  async function derive(raw,uid){
    check(/^MM-R-[a-f0-9]{64}$/i.test(raw)&&/^\d{15,22}$/.test(uid));
    const m=await crypto.subtle.importKey('raw',unhex(raw.slice(5)),{name:'HMAC',hash:'SHA-256'},false,['sign']);
    const sign=async label=>hex(new Uint8Array(await crypto.subtle.sign('HMAC',m,bytes('midnight-market/v1/'+label+'/'+uid))));
    return {key:await sign('chart'),proof:await sign('write')};
  }
  const params=(iv,uid,rev)=>({name:'AES-GCM',iv,additionalData:bytes('midnight-chart/v1/'+uid+'/'+rev)});
  const importKey=(raw,op)=>crypto.subtle.importKey('raw',unhex(raw),'AES-GCM',false,[op]);
  async function seal(data,s,rev){
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const clear=bytes(str(data));
    check(clear.length<393175);
    const ct=new Uint8Array(await crypto.subtle.encrypt(params(iv,s.uid,rev),await importKey(s.key,'encrypt'),clear));
    let body='';
    for(let i=0;i<ct.length;i+=8192)body+=String.fromCharCode(...ct.subarray(i,i+8192));
    return 'c1.'+hex(iv)+'.'+btoa(body);
  }
  async function open(raw,s,rev){
    check(typeof raw==='string'&&raw.length<=524288&&/^c1\.[a-f0-9]{24}\.[a-zA-Z0-9+/]+={0,2}$/.test(raw));
    const [,iv,ct]=raw.split('.');
    const clear=await crypto.subtle.decrypt(params(unhex(iv),s.uid,rev),await importKey(s.key,'decrypt'),Uint8Array.from(atob(ct),c=>c.charCodeAt(0)));
    const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(clear));
    check(data?.version===1&&data.tracks&&typeof data.tracks==='object'&&!Array.isArray(data.tracks));
    for(const [scope,item] of Object.entries(data.tracks)){
      check(scopes.includes(scope)&&typeof item?.key==='string'&&item.key.length<=40000&&Array.isArray(item.s)&&item.s.length<=4000);
      for(const p of item.s)check(Array.isArray(p)&&p.length===2&&validPoint(p[0],p[1]));
    }
    return data;
  }
  function holdKey(accounts,scope){
    const map=new Map();
    for(const kind of scope==='total'?scopes.slice(1):[scope]){
      check(Array.isArray(accounts?.[kind]));
      for(const h of accounts[kind]){
        const sym=String(h.symbol).toUpperCase();
        check(/^[A-Z0-9^][A-Z0-9.\-^=]{0,19}$/.test(sym)&&Number.isFinite(+h.shares)&&+h.shares>0);
        map.set(sym,(map.get(sym)||0)+ +h.shares);
      }
    }
    return [...map.keys()].sort().map(k=>k+':'+(+map.get(k).toFixed(6))).join(',');
  }
  function canonical(key){
    if(typeof key!=='string'||key.length>40000)return '';
    return key.split(',').sort((a,b)=>{
      const x=a.split(':')[0],y=b.split(':')[0];
      return x<y?-1:x>y?1:0;
    }).join(',');
  }
  const file=(store,scope)=>(/^[a-f0-9]{12}$/.test(store?.localCacheScope||'')?store.localCacheScope+'-':'')+
    'pc-samples'+(scope==='total'?'':'-'+scope);
  const validPoint=(t,v)=>Number.isSafeInteger(t)&&t>0&&Number.isFinite(v)&&v>0&&v<1e16;
  function points(list,now){
    const bins=new Map();
    for(const p of list){
      const t=p?.t,v=p?.v;
      if(!validPoint(t,v)||t<now-864e5||t>now)continue;
      const bucket=now-t<3600e3?'s'+Math.floor(t/2000):'m'+Math.floor(t/60000);
      const old=bins.get(bucket);
      if(!old||old.t<t||old.t===t&&old.v<v)bins.set(bucket,{t,v});
    }
    return [...bins.values()].sort((a,b)=>a.t-b.t);
  }
  const day=t=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(t+14400e3));
  function local(cache,key,now){
    return cache&&canonical(cache.key)===key&&Array.isArray(cache.s)?points(cache.s,now):[];
  }
  function mergeCache(a,b,now){
    const key=canonical(b.key);
    return {key,day:day(now),s:points(local(a,key,now).concat(local(b,key,now)),now)};
  }
  function preference(x,now){
    const pcRange=ranges.includes(x?.pcRange)?x.pcRange:'1d';
    const chartScope=scopes.includes(x?.chartScope)?x.chartScope:'total';
    const at=x?.chartViewAt;
    const chartViewAt=Number.isSafeInteger(at)&&at>0&&at<=now+30000?at:0;
    return {pcRange,chartScope,chartViewAt};
  }
  function create({session,read,load,write,apply,rpc,passive=false,now=Date.now,canPublish=()=>true}){
    let last=null,flight=null;
    const blank=()=>({version:1,tracks:{}});
    async function sync(){
      const s=session();
      if(!s){last=null;return 'inactive'}
      if(!validHex(s.key)||!validHex(s.proof)||!s.uid||!s.device||!Number.isSafeInteger(s.rev)||s.rev<1)return 'inactive';
      const tag=str([s.uid,s.device,s.key,s.rev]);
      const identity=()=>[file(read(),'total'),...scopes.map(k=>holdKey(read().accounts,k))];
      const expected=identity();
      check(expected.every(k=>k.length<=40000));
      if(!expected[1])return 'inactive';
      const current=()=>{
        const x=session();
        return x&&x.uid===s.uid&&x.device===s.device&&x.key===s.key&&x.proof===s.proof&&x.rev===s.rev&&same(expected,identity());
      };
      const ensure=()=>check(current());
      if(last?.tag!==tag)last={tag,rev:0,body:blank()};
      const send=async(op,extra={})=>{
        ensure();
        const out=await rpc({op,base:last.rev,portfolio:s.rev,proof:s.proof,...extra});
        ensure();
        if(out?.error)throw Error(['conflict','denied'].includes(out.error)?out.error:'unavailable');
        check(out?.uid===s.uid&&out.device===s.device&&Number.isSafeInteger(out.rev)&&out.rev>=last.rev);
        return out;
      };
      // An overlapping upload must be re-read, authenticated and merged.
      for(let attempt=0;attempt<3;attempt++){
        const r=await send('read');
        if(r.rev!==last.rev){
          const body=await open(r.sealed,s,r.rev);
          ensure();
          last={tag,rev:r.rev,body};
        }
        const remote=last.body,out=blank(),stamp=now();
        let matched=false,changed=false,ahead=false;
        const allow=await canPublish(s);
        ensure();
        for(let i=0;i<scopes.length;i++){
          const scope=scopes[i],key=expected[i+1],cloud=remote.tracks[scope];
          // Only a desktop with a confirmed portfolio can introduce new shares.
          // A phone (or an edited desktop) preserves all other remote series.
          if((passive||!allow)&&(!key||key!==cloud?.key)){
            if(cloud)out.tracks[scope]=cloud;
            continue;
          }
          if(!key)continue;
          matched=true;
          const name=file(read(),scope);
          const a=local(await load(name),key,stamp);
          ensure();
          const b=cloud?.key===key?cloud.s.map(([t,v])=>({t,v})):[];
          // An ahead-of-clock print must not be drawn early or deleted by a slower peer.
          if(b.some(p=>p.t>stamp&&p.t<=stamp+120000))ahead=true;
          const merged=points(a.concat(b),stamp);
          if(!same(a,merged)){
            const success=await write(name,{key,day:day(stamp),s:merged});
            ensure();
            check(success!==false);
            changed=true;
          }
          out.tracks[scope]={key,s:merged.map(p=>[p.t,p.v])};
        }
        if(!matched)return 'mismatch';
        const own=preference(read(),stamp),other=preference(remote.view,stamp);
        const shared=!passive||scopes.every((k,i)=>(remote.tracks[k]?.key||'')===expected[i+1]);
        const useOther=remote.view&&other.chartViewAt>=own.chartViewAt;
        out.view=shared&&!useOther?own:other;
        const incoming=shared&&useOther&&!same(own,other)?other:null;
        if(changed||incoming){ensure();await apply(incoming);ensure()}
        if(!allow||ahead||same(out,remote))return 'synced';
        const sealed=await seal(out,s,last.rev+1);
        if(!await canPublish(s))return 'retry';
        try{
          const saved=await send('save',{sealed});
          check(saved.rev===last.rev+1);
          last={tag,rev:saved.rev,body:out};
          return 'synced';
        }catch(e){
          if(e.message!=='conflict'||attempt===2)throw e;
        }
      }
      return 'retry';
    }
    function tick(){
      if(!flight)flight=sync().catch(e=>e.message==='denied'?'denied':'retry').finally(()=>{flight=null});
      return flight;
    }
    return {tick};
  }
  return {create,derive,mergeCache,holdKey,file,canonical,points,seal,open};
})();


'use strict';
// Installed by the authorized phone host. The host owns storage and networking.
// The returned callback repaints the status after a background refresh.
function installChartSettings({status,connect,forget,refresh}){
  const anchor=document.querySelector('#back [data-go="overnight"]')||document.querySelector('#back [data-go="discord"]');
  if(!anchor||document.getElementById('mmChartEntry'))return ()=>{};
  const create=(tag,text,cls)=>{
    const node=document.createElement(tag);
    if(text)node.textContent=text;
    if(cls)node.className=cls;
    return node;
  };
  const button=(text,cls)=>{
    const node=create('button',text,cls);
    node.type='button';
    return node;
  };
  const style=create('style',`
    #mmChartEntry { min-height:52px; -webkit-app-region:no-drag }
    #mmChartEntry .sic { --c:#237a71 }
    #mmChartEntry .sval { max-width:35%; white-space:normal; text-align:right }
    #mmChartDialog { box-sizing:border-box; width:min(396px,calc(100% - 28px)); max-height:86vh;
      max-height:86dvh; margin:auto; overflow:auto; overscroll-behavior:contain;
      padding:0 18px 18px; background:var(--surface,#15182b); border:1px solid #454760; border-radius:20px;
      color:var(--text,#f4f6ff); font:14px/1.45 system-ui,sans-serif; text-align:left; color-scheme:dark }
    #mmChartDialog [hidden] { display:none!important }
    #mmChartDialog .mc-top { display:flex; align-items:center; justify-content:space-between;
      gap:8px; position:sticky; top:0; padding:8px 0; background:inherit; z-index:1 }
    #mmChartDialog h2 { font-size:21px; letter-spacing:-.55px; margin:0 }
    #mmChartDialog p { margin:8px 0 12px; line-height:1.45; color:inherit }
    #mmChartDialog button, #mmChartDialog input { box-sizing:border-box; width:100%; min-height:46px;
      margin:0; border-radius:12px; padding:10px 12px; font:600 15px system-ui,sans-serif;
      text-transform:none; cursor:pointer; color:#fff; background:#564fcb; border:1px solid #7771e6 }
    #mmChartDialog button:disabled { opacity:.52 }
    #mmChartDialog input { display:block; margin:6px 0 12px; border:1px solid #767ca2; cursor:text;
      font:16px ui-monospace,monospace; background:#080d1c; -webkit-user-select:text; user-select:text }
    #mmChartDialog label { display:block; font-weight:600 }
    #mmChartDialog .mc-link { background:transparent; color:#b7c5ff; border:0; margin-top:4px }
    #mmChartDialog .mc-done { width:auto; padding-inline:6px; margin:0 }
    #mmChartDialog .mc-danger { background:#632533; border-color:#a04759 }
    #mmChartDialog .mc-privacy { color:var(--muted,#b7c0dd); font-size:13px; margin:14px 0 0 }
    #mmChartDialog .mc-state { padding:11px 12px; border-radius:12px; background:#8c9ef418; margin-top:0 }
    #mmChartDialog .mc-state b { display:block; color:#9fe9db; margin-bottom:3px }
    #mmChartDialog .mc-error { color:#ffca90 }
    #mmChartDialog .mc-error:empty { display:none }
    #mmChartDialog :focus-visible,#mmChartEntry:focus-visible { outline:2px solid #b8c7ff; outline-offset:2px }
  `);
  document.head.append(style);

  const entry=button('','snav'),icon=create('span','','sic'),label=create('span','','st');
  entry.id='mmChartEntry';
  entry.setAttribute('aria-haspopup','dialog');
  entry.setAttribute('aria-controls','mmChartDialog');
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 16 16');
  svg.setAttribute('aria-hidden','true');
  const line=document.createElementNS(svg.namespaceURI,'path');
  line.setAttribute('d','M2 12 6 8l3 2 5-6M9 4h5v5');
  line.setAttribute('fill','none');
  line.setAttribute('stroke','#fff');
  line.setAttribute('stroke-width','1.7');
  line.setAttribute('stroke-linejoin','round');
  line.setAttribute('stroke-linecap','round');
  svg.append(line);
  icon.append(svg);
  label.append(create('b','Chart sync'),create('small','Share recent charts across devices'));
  const badge=create('span','','sval'),chevron=create('span','›','chev');
  chevron.setAttribute('aria-hidden','true');
  entry.append(icon,label,badge,chevron);
  anchor.after(entry);

  const dialog=create('dialog','','no-drag'),title=create('h2','Chart sync');
  dialog.id='mmChartDialog';
  title.id='mmChartTitle';
  dialog.setAttribute('aria-labelledby',title.id);
  const head=create('div','','mc-top'),done=button('Done','mc-link mc-done');
  head.append(title,done);
  const state=create('p','','mc-state'),headline=create('b'),detail=create('span');
  state.setAttribute('role','status');
  state.setAttribute('aria-atomic','true');
  state.append(headline,detail);
  const form=create('form'),field=create('input'),keyLabel=create('label','Desktop recovery key');
  const hint=create('p','On your Mac or PC, open Settings → Account & sync → Recovery key. Paste the MM-R- key here once.');
  const error=create('p','','mc-error'),link=button('Link chart history');
  hint.id='mmChartHint';
  error.id='mmChartError';
  error.setAttribute('role','alert');
  field.id='mmChartKey';
  field.type='password';
  field.placeholder='MM-R-…';
  field.maxLength=96;
  field.spellcheck=false;
  field.autocomplete='off';
  field.setAttribute('autocorrect','off');
  field.setAttribute('autocapitalize','off');
  field.setAttribute('aria-describedby',hint.id+' '+error.id);
  keyLabel.htmlFor=field.id;
  link.type='submit';
  form.autocomplete='off';
  form.append(hint,keyLabel,field,error,link);
  const sync=button('Sync now'),unlink=button('Unlink this iPhone','mc-link');
  const confirm=create('div'),remove=button('Remove chart key','mc-danger'),cancel=button('Cancel','mc-link');
  confirm.append(create('p','Remove the chart key from this iPhone? You’ll need your desktop recovery key to link it again.'),remove,cancel);
  const privacy=create('p','This iPhone saves a separate chart key. Encrypted chart data includes symbols, share counts, totals and chart settings. Sync applies only to matching holdings and leaves your positions unchanged.','mc-privacy');
  dialog.append(head,state,form,sync,unlink,confirm,privacy);
  document.body.append(dialog);

  const states={
    off:['Off','Link this iPhone to see the last 24 hours of chart history across your devices.'],
    connected:['Linked','Chart sync is on. Sync now to check for recent activity.'],
    synced:['Synced','Chart history is up to date for matching holdings.'],
    inactive:['Waiting','Enable encrypted sync on your computer and add matching holdings on this iPhone.'],
    mismatch:['Check holdings','Check that the symbols and share counts match your desktop. Then sync again.'],
    retry:['Try again','Check your internet connection and try again.'],
    denied:['Check key','Check your Discord account and use the recovery key from that account’s desktop backup.'],
    unavailable:['Unavailable','Chart sync is unavailable. Check for an app update or try again later.']
  };
  const known=value=>typeof value==='string'&&Object.prototype.hasOwnProperty.call(states,value)?value:'unavailable';
  const read=()=>{try{return known(status())}catch{return 'unavailable'}};
  const allowed=()=>!document.hidden&&!document.body.hidden&&!document.documentElement.classList.contains('mm-locked')&&
    !(typeof window.__licensePaused==='function'&&window.__licensePaused());
  let pending='',confirming=false,session=0;
  function clear(){
    field.value='';
    field.removeAttribute('aria-invalid');
    error.textContent='';
  }
  function dismiss(){
    session++;
    clear();
    confirming=false;
    if(dialog.open)dialog.close();
  }
  function paint(result){
    const locked=!allowed();
    entry.disabled=locked;
    for(const control of [field,link,sync,unlink,remove,cancel])control.disabled=locked||!!pending;
    if(locked){dismiss();badge.textContent='';return}
    const saved=read(),value=result===undefined?saved:known(result);
    const linked=['connected','synced','mismatch','retry'].includes(value)||
      ['connected','synced','mismatch','retry'].includes(saved);
    badge.textContent=states[value][0];
    if(!dialog.open)return;
    headline.textContent=pending||states[value][0];
    detail.textContent=pending?'':states[value][1];
    form.hidden=confirming||linked||value==='unavailable';
    if(form.hidden)clear();
    sync.hidden=confirming||!form.hidden;
    sync.textContent=value==='unavailable'||value==='retry'?'Try again':'Sync now';
    unlink.hidden=confirming||!linked;
    confirm.hidden=!confirming;
  }
  async function perform(task,secret){
    if(pending||!dialog.open||!allowed())return;
    const turn=session;
    pending=task===connect?'Linking chart…':task===forget?'Unlinking…':'Syncing…';
    clear();
    confirming=false;
    paint();
    let outcome;
    try{
      const request=task===connect?connect(secret):task();
      secret='';
      outcome=known(await request);
    }catch{
      outcome='retry';
    }finally{
      secret='';
      pending='';
    }
    paint(turn===session?outcome:undefined);
    if(turn===session&&dialog.open&&allowed()){
      if(outcome==='denied'&&!form.hidden)field.setAttribute('aria-invalid','true');
      done.focus();
    }
  }
  // Settings normally binds every navigation row to a page and Enter to Done.
  // This row opens a modal and handles its own keyboard interactions.
  entry.addEventListener('click',event=>{
    event.stopImmediatePropagation();
    if(!allowed()||dialog.open)return;
    session++;
    clear();
    confirming=false;
    dialog.showModal();
    paint();
    done.focus();
  },true);
  dialog.addEventListener('keydown',event=>event.stopPropagation());
  dialog.addEventListener('close',()=>{if(!dialog.open)dismiss()});
  dialog.addEventListener('cancel',()=>clear());
  done.addEventListener('click',dismiss);
  field.addEventListener('input',()=>{
    error.textContent='';
    field.removeAttribute('aria-invalid');
  });
  form.addEventListener('submit',event=>{
    event.preventDefault();
    const raw=field.value.trim().toUpperCase();
    clear();
    if(form.hidden||pending||!dialog.open||!allowed())return;
    if(!/^MM-R-[A-F0-9]{64}$/.test(raw)){
      field.setAttribute('aria-invalid','true');
      error.textContent='Paste the full recovery key starting with MM-R-.';
      field.focus();
      return;
    }
    perform(connect,raw);
  });
  sync.addEventListener('click',()=>perform(refresh));
  unlink.addEventListener('click',()=>{confirming=true;paint();cancel.focus()});
  cancel.addEventListener('click',()=>{confirming=false;paint();unlink.focus()});
  remove.addEventListener('click',()=>{if(confirming)perform(forget)});
  const guard=()=>{if(!allowed()||entry.disabled)paint()};
  document.addEventListener('visibilitychange',guard);
  window.addEventListener('pagehide',dismiss);
  const observer=new MutationObserver(guard);
  observer.observe(document.documentElement,{attributes:true,attributeFilter:['class']});
  observer.observe(document.body,{attributes:true,attributeFilter:['hidden']});
  paint();
  return ()=>paint();
}

'use strict';
// The phone obtains only the chart subkey and write proof. Portfolio recovery
// and device login secrets stay out of preferences and cache files.
function phoneHistory({grant,read,host,load,write,apply}){
  let engine=null,identity=null,paired=null,task=null,generation=0,value='off';
  const valid=x=>x&&/^[0-9a-f]{64}$/.test(x.key)&&/^[0-9a-f]{64}$/.test(x.proof);
  const same=(a,b)=>a&&b&&a.uid===b.uid&&a.device===b.device;
  const session=()=>{
    const x=grant();
    return same(x,identity)&&valid(paired)&&!document.hidden?{...x,...paired}:null;
  };
  const update=state=>{value=state;paint();return state};
  function reset(){generation++;identity=null;engine=null;paired=null}
  function mount(x,pair){
    identity=x;
    paired={key:pair.key,proof:pair.proof};
    engine=ChartCore.create({passive:true,session,read,load,write,apply,
      rpc:args=>host('chartRpc',{uid:x.uid,args})});
  }
  async function exchange(){
    const id=generation,x=grant();
    if(!x||document.hidden)return value;
    if(!window.crypto?.subtle)return update('unavailable');
    try{
      if(!same(identity,x)||!paired){
        const pair=await host('chartCredentials',{uid:x.uid});
        if(id!==generation||!same(x,grant()))return value;
        if(!valid(pair))return update(pair?.error?'unavailable':'off');
        mount(x,pair);
      }
      const result=await engine.tick();
      if(id!==generation||!same(x,grant()))return value;
      return update(result);
    }catch{return id===generation?update('unavailable'):value}
  }
  function refresh(){
    if(!task)task=exchange().finally(()=>{task=null});
    return task;
  }
  async function connect(raw){
    const x=grant();
    if(!x||!window.crypto?.subtle)return update('unavailable');
    if(!x.rev)return update('inactive');
    reset();
    const id=generation;
    try{
      const pair=await ChartCore.derive(String(raw).trim().toUpperCase(),x.uid);
      raw='';
      if(id!==generation||!same(x,grant()))return value;
      const result=await host('chartRpc',{uid:x.uid,args:{op:'read',base:0,portfolio:x.rev,proof:pair.proof}});
      if(id!==generation||!same(x,grant()))return value;
      if(result?.error==='denied')return update('denied');
      if(!same(result,x)||!Number.isSafeInteger(result.rev)||result.rev<0)throw Error('unavailable');
      if(result.rev)await ChartCore.open(result.sealed,{...x,...pair},result.rev);
      if(id!==generation||!same(x,grant()))return value;
      const ack=await host('chartCredentials',{uid:x.uid,...pair});
      if(!ack?.ok)throw Error('storage');
      if(id!==generation||!same(x,grant()))return value;
      mount(x,pair);
      update('connected');
      return await exchange();
    }catch{return id===generation?update('unavailable'):value}
  }
  async function forget(){
    const x=grant();
    reset();
    if(!x)return update('unavailable');
    try{
      const ack=await host('chartCredentials',{uid:x.uid,forget:true});
      return update(ack?.ok?'off':'unavailable');
    }catch{return update('unavailable')}
  }
  const paint=installChartSettings({status:()=>value,connect,forget,refresh});
  void refresh();
  setInterval(()=>{if(paired&&grant()&&!document.hidden)void refresh()},30000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)setTimeout(refresh,1500)});
  return {refresh};
}
