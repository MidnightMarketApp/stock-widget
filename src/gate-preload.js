'use strict';
// The locked window never receives the widget preload or its data API.
const {contextBridge,ipcRenderer}=require('electron');
const operations=new Set(['state','discord_login','signin','retry','discord_cancel','quit','update','logout']);
contextBridge.exposeInMainWorld('license',async (op,args={})=>{
  if(!operations.has(op))return {stage:'locked',error:'denied'};
  const fields={};
  if(op==='discord_login'||op==='signin'){
    fields.key=typeof args?.key==='string'?args.key:'';
    if(op==='signin')fields.code=typeof args?.code==='string'?args.code:'';
  }
  const s=await ipcRenderer.invoke('mm:license',op,fields);
  if(op==='update'&&Object.hasOwn(s||{},'update')){
    const error=s.update===true?'updated':s.update===false?'up_to_date':s.update==='busy'?'busy':'update_failed';
    return {stage:s.stage,error,hasSession:s.hasSession===true};
  }
  return {stage:s?.stage,error:s?.error,hasSession:s?.hasSession===true};
});
