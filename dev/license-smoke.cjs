'use strict';
const {app,BrowserWindow,safeStorage,shell}=require('electron');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
if(process.env.GITHUB_ACTIONS!=='true')throw Error('Isolated CI only');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'midnight-ci-'));
app.setPath('appData',home);app.setPath('userData',home);
const env=path.join(home,'Midnight Market Development');
fs.mkdirSync(env,{recursive:true});
fs.writeFileSync(path.join(env,'widget-data.json'),JSON.stringify({holdingsAsOf:{individual:'2026-12-14'},accounts:{individual:[{symbol:'XYZ',shares:10,cost:100}],roth:[]},watchlist:['ABC'],autoImport:false}));
let opened=false,seenGate=false,verified=false,denied=false;
const pass={uid:'12345678912345678',device:'12345678-1234-4123-8123-123456789012',rev:0,expires:null,sessionEnds:new Date(Date.now()+86400000).toISOString()};
const key='MM-L-'+'A'.repeat(32), code='MM-D-'+'B'.repeat(32);
let token;

global.fetch=async (url,options)=>{
  if(String(url).endsWith('/desktop/discord')&&JSON.parse(options.body).op==='config')
    return Response.json({app:'12345678912345678'});
  if(String(url).endsWith('/rpc/mm_portal')){
    const {args:p}=JSON.parse(options.body);
    if(p.op==='redeem'&&p.code===code){
      if(!p.key){denied=true;return Response.json({error:'license_required'})}
      if(p.key===key){token=p.token;return Response.json(pass)}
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
  const csv=path.join(home,'test-history.csv');
  require('electron').dialog.showOpenDialog=async()=>({canceled:false,filePaths:[csv]});
  const buy=(day,qty)=>'12/'+day+'/2026,Individual,YOU BOUGHT,XYZ,'+qty+',100,'+(-qty*100);
  const runImport=async(rows,expected)=>{
    fs.writeFileSync(csv,'Run Date,Account,Action,Symbol,Quantity,Price ($),Amount ($)\n'+rows.join('\n'));
    const result=await js("widget.importActivity('individual')");
    assert.equal(result.store.accounts.individual[0].shares,expected);
  };
  const rows=[buy(15,1),buy(15,2),buy(17,3),buy(16,4)];
  await runImport(rows.slice(0,1),11);
  await runImport(rows.slice(0,2),13);
  await runImport(rows.slice(2,3),16);
  await runImport(rows.slice(3),20);
  await runImport(rows,20);
  assert.equal((await js("widget.getStore()")).trades.length,4);
  console.log('PASS: real import IPC applied late and same-day fills and skipped duplicates.');
  app.exit(0);
}
require('electron').Menu.prototype.popup=function(){
  const settings=this.items.find(item=>item.label.startsWith('Settings'));
  assert.ok(settings,'native Settings menu item');
  settings.click();
};
require('../main.js');
