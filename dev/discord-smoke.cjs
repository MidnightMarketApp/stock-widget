'use strict';
const {app,BrowserWindow,safeStorage,shell}=require('electron');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
if(process.env.GITHUB_ACTIONS!=='true')throw Error('Isolated CI only');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'midnight-ci-'));
app.setPath('appData',home);app.setPath('userData',home);
const env=path.join(home,'Midnight Market Development');
fs.mkdirSync(env,{recursive:true});
fs.writeFileSync(path.join(env,'widget-data.json'),JSON.stringify({accounts:{individual:[],roth:[]},watchlist:['ABC'],autoImport:false}));
let opened=false;
global.fetch=async (url,options)=>{
  if(String(url).endsWith('/desktop/discord')&&JSON.parse(options.body).op==='config')
    return Response.json({app:'12345678912345678'});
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
  assert.ok(w.getURL().endsWith('/src/account.html'));
  assert.equal(safeStorage.isEncryptionAvailable(),true);
  assert.equal(safeStorage.decryptString(safeStorage.encryptString('roundtrip')),'roundtrip');
  console.log('OS protected storage round trip passed');
  const wait=async s=>{for(let i=0;i<100;i++){if(await js(s))return;await new Promise(ok=>setTimeout(ok,100))}throw Error('Missing '+s)};
  await wait("typeof document.getElementById('mmEntry').onclick==='function'&&!!store");
  assert.equal((await js("widget.account('state')")).stage,'signed_out');
  await js("document.getElementById('menuBtn').click()");
  await wait("document.getElementById('mmEntry').getBoundingClientRect().height>0");
  await js("document.getElementById('mmEntry').click()");
  const click=k=>js("document.querySelector('[data-mm="+k+"]').click()");
  const visible=k=>wait("document.querySelector('[data-mm="+k+"]')?.getBoundingClientRect().height>0");
  await visible('discord_login');
  assert.ok(await js("document.getElementById('mmPortal').scrollWidth<=document.getElementById('mmPortal').clientWidth+1"));
  await click('activate');await wait("!!document.getElementById('mmKey')");
  await click('state');await visible('manual');await click('manual');
  await wait("!!document.getElementById('mmCode')");
  await click('state');await visible('discord_login');
  await click('discord_login');await visible('discord_cancel');
  for(let i=0;i<50&&!opened;i++)await new Promise(ok=>setTimeout(ok,100));
  assert.ok(opened,'authorization handoff');
  await click('discord_cancel');await visible('discord_login');
  await click('close');
  assert.deepEqual((await js("widget.getStore()")).watchlist,['ABC']);
  console.log('PASS: Settings, account IPC, activation, manual recovery, browser handoff, cancellation and preservation of local watchlist.');
  app.exit(0);
}
require('electron').Menu.prototype.popup=function(){
  const settings=this.items.find(item=>item.label.startsWith('Settings'));
  assert.ok(settings,'native Settings menu item');
  settings.click();
};
require('../main.js');
