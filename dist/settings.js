'use strict';

(()=>{
 const bridge=globalThis.nativeSettings;
 const bindings={
  cameraUp:['Камера вверх','ArrowUp',null],cameraLeft:['Камера влево','KeyA','ArrowLeft'],
  cameraDown:['Камера вниз','KeyS','ArrowDown'],cameraRight:['Камера вправо','KeyD','ArrowRight'],
  capital:['Вернуться к столице','Home'],muster:['Набор войска','KeyG'],
  city:['Город','KeyQ'],grain:['Ферма','KeyW'],wood:['Лесопилка','KeyE'],
  iron:['Рудник','KeyR'],cloth:['Ткацкая','KeyT'],port:['Порт','KeyY']
 };
 const oldKeys={cameraUp:['KeyW','ArrowUp'],
  city:['Digit1'],grain:['Digit2'],wood:['Digit3'],iron:['Digit4'],cloth:['Digit5'],port:['Digit6']};
 const defaultKeys=Object.fromEntries(Object.entries(bindings).map(([action,[,...keys]])=>[action,keys]));
 const groups={
  graphics:{renderScale:1,msaa:true,fpsCounter:false,fullscreen:bridge?.defaultFullscreen??false,fpsLimit:0,trees:true,actorShadows:true},
  audio:{muted:false,volume:100,selectionVolume:100,worldVolume:100,battleVolume:100},
  controls:{panSpeed:100,zoomSpeed:100,mouseSpeed:100,keys:defaultKeys}
 };
 const defaults=Object.assign({},...Object.values(groups));
 const settings={...defaults};
 const listeners=new Set(),pending=new Set();
 let loading=!!bridge;
 const validKey=code=>typeof code==='string'&&/^(Key[A-Z]|Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown|Insert|Delete|Space|Bracket(Left|Right)|Minus|Equal|Comma|Period|Slash|Backslash|Semicolon|Quote|Backquote)$/.test(code);
 const normalizeKey=code=>/^Numpad\d$/.test(code)?'Digit'+code.at(-1):code;
 const keyName=code=>({ArrowUp:'↑',ArrowDown:'↓',ArrowLeft:'←',ArrowRight:'→',Space:'Space',PageUp:'PgUp',PageDown:'PgDn',Insert:'Ins',Delete:'Del',BracketLeft:'[',BracketRight:']',Minus:'−',Equal:'=',Comma:',',Period:'.',Slash:'/',Backslash:'\\',Semicolon:';',Quote:"'",Backquote:'`'}[code]??code?.replace(/^(Key|Digit)/,'')??'—');
 function sanitizeKeys(value){
  const keys={},used=new Set();
  for(const [action,list] of Object.entries(defaultKeys)){
   const input=value?.[action],legacy=oldKeys[action];
   if(!Array.isArray(input)||legacy&&JSON.stringify(input)===JSON.stringify(legacy))continue;
   const custom=input.slice(0,list.length).map((key,index)=>key===null&&index===1?null:validKey(key)&&!used.has(key)?key:undefined);
   for(const code of custom)if(code)used.add(code);
   keys[action]=custom;
  }
  const fallback=['KeyU','KeyI','KeyO','KeyP','KeyH','KeyJ','KeyK','KeyL','KeyV','KeyB','KeyN','KeyM','PageUp','PageDown','End'];
  for(const [action,list] of Object.entries(defaultKeys)){
   const custom=keys[action];
   keys[action]=list.map((preferred,index)=>{
    if(custom?.[index]!==undefined)return custom[index];
    if(preferred===null)return null;
    const code=[preferred,...fallback].find(key=>!used.has(key));
    if(code)used.add(code);
    return code??null;
   });
  }
  return keys;
 }
 function sanitize(key,value){
  if(key==='keys')return sanitizeKeys(value);
  if(key==='renderScale')return [.5,.75,1].includes(value)?value:undefined;
  if(key==='fpsLimit')return [0,30,60,120].includes(value)?value:undefined;
  if(typeof defaults[key]==='boolean')return typeof value==='boolean'?value:undefined;
  if(Number.isFinite(value))return Math.min(key.endsWith('Speed')?160:100,Math.max(key.endsWith('Speed')?40:0,Math.round(value)));
 }
 function snapshot(){return {...settings,keys:Object.fromEntries(Object.entries(settings.keys).map(([action,list])=>[action,[...list]]))};}
 function apply(patch,send=false){
  const changed={};
  for(const key of Object.keys(defaults)){
   const value=sanitize(key,patch?.[key]);
   if(patch?.[key]===undefined||value===undefined||JSON.stringify(value)===JSON.stringify(settings[key]))continue;
   settings[key]=changed[key]=value;
   if(send&&loading)pending.add(key);
  }
  if(!Object.keys(changed).length)return;
  if(send)gamePersistence.savePreference('preferences',snapshot());
  if(send&&bridge)Promise.resolve(bridge.set(changed)).catch(console.warn);
  for(const listener of listeners)listener(snapshot());
 }
 apply(gamePersistence.preference('preferences'));
 const ready=bridge?Promise.resolve().then(()=>bridge.get()).then(native=>{
  const initial={...native};
  for(const key of pending)delete initial[key];
  apply(initial);
 }).catch(()=>{}).finally(()=>{loading=false;pending.clear();}):Promise.resolve();
 globalThis.BALTIC_SETTINGS={
  get current(){return snapshot();},ready,bindings,validKey,normalizeKey,keyName,
  getKey(action,index=0){return settings.keys[action]?.[index];},
  actionFor(code){return Object.keys(bindings).find(action=>settings.keys[action].includes(normalizeKey(code)));},
  update(patch){apply(patch,true);},
  reset(group='graphics'){const {fullscreen,...rest}=groups[group];apply(rest,true);},
  defaultFullscreen:defaults.fullscreen,
  onChange(listener){listeners.add(listener);return()=>listeners.delete(listener);},
  hasNative:!!bridge
 };
})();
