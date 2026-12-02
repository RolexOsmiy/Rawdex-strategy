'use strict';

(() => {
 const invoke=globalThis.__TAURI__?.core?.invoke;
 const legacy={preferences:'baltic-settings',language:'baltic-ways.language',mods:'baltic-ways.enabled-mods'};
 const pending=new Map();
 const startup=globalThis.nativePlayerData;
 const sessionKey=file=>'duchies-player-data:'+startup?.session+':'+file;
 function preference(file){
  try{
   const native=invoke&&(sessionStorage.getItem(sessionKey(file))??startup?.[file]);
   if(native)return JSON.parse(native);
   const old=localStorage.getItem(legacy[file]);
   if(old==null)return null;
   const value=file==='language'?old:JSON.parse(old);
   if(invoke)savePreference(file,value,{strict:true}).then(()=>{
    localStorage.removeItem(legacy[file]);
   }).catch(()=>{});
   return value;
  }catch{return null}
 }
 function savePreference(file,value,{strict=false}={}){
  const encoded=JSON.stringify(value);
  if(!invoke){
   try{localStorage.setItem(legacy[file],file==='language'?value:encoded)}catch{}
   return Promise.resolve();
  }
  const cache=()=>{try{sessionStorage.setItem(sessionKey(file),encoded)}catch{}};
  if(!strict)cache();
  const previous=pending.get(file)||Promise.resolve();
  const next=previous.catch(()=>{}).then(async()=>{
   const cloud=await invoke('save_player_data',{file,value:encoded});
   if(strict)cache();
   return cloud;
  });
  pending.set(file,next);
  return strict?next:next.catch(error=>console.warn('Player data:',error));
 }
 function browserCampaign(write,value){
  return new Promise((resolve,reject)=>{
   const open=indexedDB.open('duchies-campaign',1);
   open.onupgradeneeded=()=>open.result.createObjectStore('saves');
   open.onerror=()=>reject(open.error);
   open.onsuccess=()=>{
    const db=open.result,tx=db.transaction('saves',write?'readwrite':'readonly'),store=tx.objectStore('saves');
    const request=write?store.put(value,'latest'):store.get('latest');
    tx.oncomplete=()=>{db.close();resolve(write?false:request.result)};
    tx.onabort=()=>{db.close();reject(tx.error)};
   };
  });
 }
 globalThis.gamePersistence={
  preference,savePreference,
  async loadCampaign(){
   const value=invoke?await invoke('load_player_data',{file:'campaign'}):await browserCampaign(false);
   return value?JSON.parse(value):null;
  },
  saveCampaign(value){
   const encoded=JSON.stringify(value);
   return invoke?invoke('save_player_data',{file:'campaign',value:encoded}):browserCampaign(true,encoded);
  }
 };
})();
