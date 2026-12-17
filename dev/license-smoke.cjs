'use strict';
const {app,BrowserWindow,safeStorage,shell}=require('electron');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
if(process.env.GITHUB_ACTIONS!=='true')throw Error('Isolated CI only');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'midnight-ci-'));
app.setPath('appData',home);app.setPath('userData',home);
const env=path.join(home,'Midnight Market Development');
fs.mkdirSync(env,{recursive:true});
fs.writeFileSync(path.join(env,'widget-data.json'),JSON.stringify({accounts:{individual:[{symbol:'ABC',shares:3,cost:70}],roth:[]},watchlist:['ABC'],autoImport:false}));
let opened=false,seenGate=false,verified=false,denied=false;
const pass={uid:'12345678912345678',device:'12345678-1234-4123-8123-123456789012',rev:0,expires:null,sessionEnds:new Date(Date.now()+86400000).toISOString()};
const key='MM-L-'+'A'.repeat(32), code='MM-D-'+'B'.repeat(32);
let token,seeded,seedProof,seenChart=false;
const Chart=require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../mobile/chart-sync.js'),'utf8')+'\nChartCore',{crypto:require('node:crypto').webcrypto,TextEncoder,TextDecoder,btoa,atob});
const t=Date.now()-1200000;


global.fetch=async (url,options)=>{
  if(String(url).endsWith('/desktop/discord')&&JSON.parse(options.body).op==='config')
    return Response.json({app:'12345678912345678'});
  if(String(url).endsWith('/rpc/mm_chart')){
    const {args:p}=JSON.parse(options.body);
    assert.equal(p.proof,seedProof);
    assert.equal(p.token,token);
    assert.equal(p.portfolio,1);
    seenChart=true;
    return Response.json({uid:pass.uid,device:pass.device,rev:1,sealed:seeded});
  }
  if(String(url).endsWith('/rpc/mm_portal')){
    const {args:p}=JSON.parse(options.body);
    if(p.op==='redeem'&&p.code===code){
      if(!p.key){denied=true;return Response.json({error:'license_required'})}
      if(p.key===key){token=p.token;return Response.json(pass)}
    }
    if(p.op==='save'&&p.token===token&&p.proof===seedProof&&p.base===0){
      pass.rev=1;
      return Response.json(pass);
    }
    if(p.op==='status'&&token&&token===p.token){
      verified=true;
      return Response.json(pass);
    }
    return Response.json({error:'denied'});
  }
  throw Error('Test network disabled');
};
shell.openExternal=async url=>{
  assert.equal(new URL(url).origin,'https://discord.com');
  opened=true;
};
const fail=e=>{console.error('Smoke test error',e.message,e.stack);app.exit(1)};
process.on('uncaughtException',fail);
setTimeout(()=>fail(Error('Smoke test deadline')),60000);
app.on('web-contents-created',(_e,w)=>{
  w.on('preload-error',(_e,_p,error)=>fail(error));
  w.on('did-fail-load',(_e,n,msg)=>fail(Error(n+' '+msg)));
  w.once('did-finish-load',()=>verify(w).catch(fail));
});
async function verify(w){
  const js=s=>w.executeJavaScript(s);
  console.log('Native Electron',process.versions.electron,process.platform,process.arch);
  const wait=async s=>{for(let i=0;i<100;i++){if(await js(s))return;await new Promise(ok=>setTimeout(ok,100))}throw Error('Missing '+s)};
  if(w.getURL().endsWith('/src/gate.html')){
    assert.ok(!seenGate&&!verified);
    seenGate=true;
    await wait("typeof window.license==='function'&&!document.getElementById('credentials').hidden");
    assert.equal(BrowserWindow.getAllWindows().length,1);
    assert.equal(await js("typeof window.widget"),'undefined');
    assert.equal(await js("typeof window.require"),'undefined');
    assert.equal((await js("license('state')")).stage,'signed_out');
    assert.equal((await js("license('getStore')")).error,'denied');
    const byId=id=>"document.getElementById('"+id+"')";
    const click=id=>js(byId(id)+'.click()');
    const visible=id=>wait(byId(id)+'.getBoundingClientRect().height>0&&!'+byId(id)+'.disabled');
    await visible('returning');
    assert.ok(await js("document.documentElement.scrollWidth<=innerWidth+1"));
    await click('returning');
    await visible('cancel');
    for(let i=0;i<50&&!opened;i++)await new Promise(ok=>setTimeout(ok,100));
    assert.ok(opened,'authorization handoff');
    await click('cancel');await visible('returning');
    await click('manual');await visible('submitCode');
    await js(byId('discordCode')+".value='"+code+"'");
    await click('submitCode');await visible('submitCode');
    assert.ok(denied&&!verified,'first sign-in requires an issued key');
    assert.equal((await js("license('state')")).stage,'signed_out');
    assert.equal(BrowserWindow.getAllWindows().length,1);
    await js(byId('licenseKey')+".value='"+key+"';"+byId('discordCode')+".value='"+code+"'");
    console.log('PASS: isolated gate, Discord handoff, cancellation and rejection of a missing license.');
    await click('submitCode');
    return;
  }
  assert.ok(seenGate&&verified,'No widget before status verification');
  assert.ok(w.getURL().endsWith('/src/account.html'));
  assert.equal(await js("typeof window.license"),'undefined');
  assert.equal(BrowserWindow.getAllWindows().length,1);
  assert.equal(safeStorage.isEncryptionAvailable(),true);
  assert.equal(safeStorage.decryptString(safeStorage.encryptString('roundtrip')),'roundtrip');
  console.log('OS protected storage round trip passed');
  await wait("typeof document.getElementById('mmEntry').onclick==='function'&&!!store");
  assert.equal((await js("widget.account('state')")).stage,'create');
  const click=k=>js("document.querySelector('[data-mm="+k+"]').click()");
  const visible=k=>wait("document.querySelector('[data-mm="+k+"]')?.getBoundingClientRect().height>0");
  await visible('make_key');
  await visible('logout');
  assert.ok(await js("document.getElementById('mmPortal').scrollWidth<=document.getElementById('mmPortal').clientWidth+1"));
  await click('close');
  await wait("!overlay&&!document.getElementById('mmPortal').open");
  await js("document.getElementById('menuBtn').click()");
  await wait("document.getElementById('mmEntry').getBoundingClientRect().height>0");
  await js("document.getElementById('mmEntry').click()");
  await visible('logout');
  await click('close');
  assert.deepEqual((await js("widget.getStore()")).watchlist,['ABC']);
  const saved=JSON.parse(safeStorage.decryptString(fs.readFileSync(path.join(env,'sync-session.bin'))));
  assert.equal(saved.owner.uid,pass.uid);
  assert.equal(saved.session.token,token);
  assert.equal(saved.session.paused,true);
  assert.equal(saved.session.needsSetup,true);
  console.log('PASS: OS protected license, unlock without sync, Settings, account IPC and preservation of local watchlist.');
  const recovery=(await js("widget.account('make_key')")).recovery;
  const pair=await Chart.derive(recovery,pass.uid);
  seedProof=pair.proof;
  const one={key:'ABC:3',s:[[t,225],[t+300000,233.5]]};
  seeded=await Chart.seal({version:1,tracks:{total:one,individual:one},view:{pcRange:'1h',chartScope:'total',chartViewAt:Date.now()-60e3}},{uid:pass.uid,...pair},1);
  assert.equal((await js("widget.account('start',{saved:true})")).stage,'connected');
  await js("widget.account('sync')");
  await wait("store.pcRange==='1h'&&recordings.get('total')?.points?.some(p=>p.v===233.5)");
  assert.ok(seenChart);
  const data=await js("widget.kvGet('pc-samples')");
  assert.deepEqual(data.s,[{t,v:225},{t:t+300000,v:233.5}]);
  assert.equal((await js("widget.account('state')")).rev,1);
  assert.equal((await js("widget.getStore()")).accounts.individual[0].shares,3);
  console.log('PASS: encrypted history from a second device hydrated the 1H chart without a portfolio edit.');
  app.exit(0);
}
require('electron').Menu.prototype.popup=function(){
  const settings=this.items.find(item=>item.label.startsWith('Settings'));
  assert.ok(settings,'native Settings menu item');
  settings.click();
};
require('../main.js');
