'use strict';

(()=>{
 const invoke=globalThis.__TAURI__?.core?.invoke;
 const targets={city:'building.city',grain:'building.farm',wood:'building.sawmill',
  iron:'building.mine',cloth:'building.weavery',port:'building.port'};
 const labels={'building.city':'Город','building.farm':'Ферма','building.sawmill':'Лесопилка',
  'building.mine':'Рудник','building.weavery':'Ткацкая','building.port':'Порт'};
 const problems={
  waiting_for_steam:'Ожидает загрузки в Steam.',
  manifest_missing:'В папке мода отсутствует mod.json.',
  manifest_invalid:'Проверьте содержимое mod.json.',
  manifest_version:'Версия формата мода не поддерживается.',
  model_unavailable:'Файл модели недоступен или превышает 8 МБ.',
  model_invalid:'Неподдерживаемая модель GLB.',
  mod_unavailable:'Папка мода недоступна.',
  mod_content_invalid:'Проверьте правила, сценарии и формат файлов мода.',
  asset_invalid:'Неверный формат текстуры или звука.',
  asset_unavailable:'Файл текстуры или звука недоступен либо превышает лимит.'
 };
 const get=id=>document.getElementById(id);
 const models=new Map(),assets={textures:new Map(),audio:new Map()};
 const workshopKey=/^workshop:[1-9]\d{0,19}$/;
 let catalog={entries:[],workshopAvailable:false},enabled=[];
 let changing=false,checking=false,restoring=null,cloudPending=false;
 try{
  const stored=gamePersistence.preference('mods');
  if(Array.isArray(stored))enabled=[...new Set(stored.filter(key=>
   typeof key==='string'&&(key.startsWith('local:')||workshopKey.test(key))))].slice(0,64);
 }catch{}

 const keyFor=entry=>entry.workshopId?'workshop:'+entry.workshopId:entry.key;
 function activeKeys(entries){
  const aliases=new Map(entries.map(entry=>[entry.key,keyFor(entry)]));
  return [...new Set(enabled.map(key=>aliases.get(key)??key))];
 }
 function requestDownloads(entries=[]){
  const local=new Set(entries.filter(entry=>entry.source==='local'&&entry.manifest).map(keyFor));
  const keys=activeKeys(entries).filter(key=>workshopKey.test(key)&&!local.has(key));
  if(!restoring&&keys.length)restoring=invoke('restore_workshop_mods',{keys})
   .catch(error=>console.warn('Workshop restore:',error)).finally(()=>{restoring=null});
 }
 async function saveEnabled(keys){
  cloudPending=(await gamePersistence.savePreference('mods',keys,{strict:true}))===false;
  enabled=keys;
 }
 const setStatus=messages=>{get('front-mod-status').textContent=messages.filter(Boolean).join('\n')};
 const pendingSync=()=>cloudPending?'Список модов сохранён на этом ПК. Steam Cloud пока недоступен.':'';

 async function readModel(entry,target){
  const binary=await invoke('read_mod_model',{key:entry.key,target});
  const model=await globalThis.decodeModModel(binary,entry.manifest.models[target].scale);
  modCheck(!target.startsWith('unit.')||model.length/18<=600);
  return model;
 }

 async function readAsset(entry,kind,target){
  const bytes=await invoke('read_mod_asset',{key:entry.key,kind,target});
  if(kind==='audio')checkedModWave(bytes);
  const url=URL.createObjectURL(new Blob([bytes],{type:kind==='textures'?'image/png':'audio/wav'}));
  try{
   if(kind==='textures'){
    const image=new Image();
    image.src=url;
    await image.decode();
    modCheck(image.width>0&&image.height>0&&image.width<=2048&&image.height<=2048);
   }
   return {url,size:bytes.byteLength};
  }catch(error){URL.revokeObjectURL(url);throw error}
 }

 function checkedEntries(entries){
  return entries.map(entry=>{
   if(!entry.manifest)return entry;
   try{return {...entry,manifest:checkedModManifest(entry.manifest)}}
   catch{return {...entry,manifest:null,problem:'mod_content_invalid'}}
  });
 }
 async function linkPublications(entries){
  if(!entries.length)return;
  try{
   const links=await invoke('workshop_projects',{keys:entries.map(entry=>entry.key)});
   for(const entry of entries){
    const link=links[entry.key];
    entry.publication=link?.Ok;
    entry.publicationChecked=Object.hasOwn(link??{},'Ok');
    if(entry.publication?.published)entry.workshopId=entry.publication.itemId;
   }
  }catch(error){console.warn('Workshop publications:',error)}
 }
 async function enabledEntries(requireWorkshop=false){
  if(!invoke||!enabled.length)return [];
  const {entries,workshopAvailable}=await invoke('list_mods');
  const checked=checkedEntries(entries);
  const available=new Set(checked.filter(entry=>entry.manifest).map(keyFor));
  if(workshopAvailable&&enabled.some(key=>workshopKey.test(key)&&!available.has(key)))
   await linkPublications(checked.filter(entry=>entry.source==='local'&&entry.manifest&&!entry.workshopId));
  const byKey=new Map(checked.map(entry=>[entry.key,entry]));
  for(const entry of checked){
   if(entry.manifest&&!byKey.get(keyFor(entry))?.manifest)byKey.set(keyFor(entry),entry);
  }
  const keys=activeKeys(checked);
  if(requireWorkshop&&keys.some(key=>workshopKey.test(key)&&!byKey.get(key)?.manifest))
   throw Error('Включённые моды Workshop ещё недоступны. Дождитесь загрузки в Steam или отключите их в меню модов.');
  return keys.map(key=>byKey.get(key)).filter(entry=>entry?.manifest);
 }
 function scenariosFrom(entries){
  const scenarios=new Map();
  for(const entry of entries)for(const scenario of entry.manifest.scenarios)
   scenarios.set('mod:'+entry.manifest.id+':'+scenario.id,scenario);
  return scenarios;
 }
 async function validate(entry){
  for(const target of Object.keys(entry.manifest.models))await readModel(entry,target);
  for(const kind of Object.keys(assets))for(const target of Object.keys(entry.manifest[kind])){
   const asset=await readAsset(entry,kind,target);
   URL.revokeObjectURL(asset.url);
  }
 }
 async function prepare(scenarioId,saved){
  const entries=await enabledEntries(!saved).catch(error=>{
   if(!saved)throw error;
   console.warn('Загрузка модов',error);
   return [];
  });
  const scenario=scenarioId?scenariosFrom(entries).get(scenarioId):null;
  if(scenarioId&&!scenario&&!saved)throw Error('Мод сценария недоступен или выключен.');
  const rules={};
  if(!saved)for(const entry of entries)Object.assign(rules,entry.manifest.rules);
  globalThis.campaignModSetup=checkedModSession(saved??{rules,scenario,scenarioId});
  for(const entry of entries.slice().reverse()){
   for(const target of Object.keys(entry.manifest.models)){
    if(models.has(target))continue;
    try{models.set(target,await readModel(entry,target))}
    catch(error){console.warn('Мод '+entry.manifest.id+' · '+target,error)}
   }
   for(const kind of Object.keys(assets))for(const target of Object.keys(entry.manifest[kind])){
    if(assets[kind].has(target))continue;
    try{assets[kind].set(target,(await readAsset(entry,kind,target)).url)}
    catch(error){console.warn('Мод '+entry.manifest.id+' · '+target,error)}
   }
  }
  return globalThis.campaignModSetup;
 }

 function render(){
  const list=get('front-mod-list');
  list.replaceChildren();
  get('front-workshop').disabled=!catalog.workshopAvailable;
  const active=activeKeys(catalog.entries);
  const displayed=new Set(catalog.entries.flatMap(entry=>[entry.key,keyFor(entry)]));
  const unavailable=active.filter(key=>!displayed.has(key)).map(key=>({
   key,source:workshopKey.test(key)?'workshop':'local',
   problem:workshopKey.test(key)?'waiting_for_steam':'mod_unavailable'
  }));
  for(const entry of [...catalog.entries,...unavailable]){
   const row=document.createElement('li'),details=document.createElement('div');
   const title=document.createElement('strong'),source=document.createElement('small');
   title.textContent=entry.manifest?.name??entry.key.slice(entry.key.indexOf(':')+1);
   title.setAttribute('translate','no');
   const origin=entry.source==='workshop'?'Steam Workshop':'Локальный мод';
   source.textContent=origin;
   details.append(title,source);
   row.append(details);
   const key=keyFor(entry),isEnabled=active.includes(key);
   if(entry.problem){
    const problem=document.createElement('small');
    problem.className='front-mod-error';
    problem.textContent=problems[entry.problem]??entry.problem;
    details.append(problem);
   }else{
    const replacements=document.createElement('small');
    replacements.textContent=Object.keys(entry.manifest.models)
     .map(key=>globalThis.gameI18n?.display(labels[key]??key)??labels[key]??key)
     .concat(Object.keys(entry.manifest.textures),Object.keys(entry.manifest.audio),
     Object.keys(entry.manifest.rules).length?['Правила игры']:[],entry.manifest.scenarios.map(scenario=>scenario.title)).join(' · ');
    details.append(replacements);
    if(isEnabled&&(Object.keys(entry.manifest.rules).length||entry.manifest.scenarios.length)){
     const scope=document.createElement('small');
     scope.className='front-mod-warning';
     const message=Object.keys(entry.manifest.rules).length
      ?'Мод «{0}» меняет правила. Достижения в новых партиях отключены.'
      :'Достижения отключаются при запуске сценария мода «{0}».';
     scope.textContent=(globalThis.gameI18n?.display(message)??message).replace('{0}',()=>entry.manifest.name);
     scope.setAttribute('translate','no');
     details.append(scope);
    }
   }
   if(entry.manifest||isEnabled){
    const button=document.createElement('button');
    button.className='front-button front-secondary';
    button.type='button';
    button.dataset.modKey=entry.key;
    button.disabled=changing||checking;
    button.setAttribute('aria-pressed',String(isEnabled));
    button.textContent=isEnabled?'Отключить':'Включить';
    button.onclick=async()=>{
     if(changing||checking)return;
     if(!isEnabled&&active.length>=64){setStatus(['Можно включить до 64 модов.',pendingSync()]);return}
     changing=true;
     const reselect=document.activeElement===button;
     for(const control of list.querySelectorAll('button'))control.disabled=true;
     get('front-mod-refresh').disabled=true;
     let message='Изменения вступят в силу при загрузке карты.';
     try{
      if(!isEnabled)await validate(entry);
      try{await saveEnabled(isEnabled?active.filter(value=>value!==key):[...active,key])}
      catch(error){
       console.warn('Mod preferences:',error);
       message='Не удалось сохранить список модов.';
      }
     }catch(error){
      message=problems[error?.message??error]??error?.message??'Модель не удалось загрузить.';
     }finally{
      changing=false;
      get('front-mod-refresh').disabled=false;
      render();
      if(reselect&&!get('front-mods-title').closest('[hidden]'))
       [...list.querySelectorAll('[data-mod-key]')].find(control=>control.dataset.modKey===entry.key)?.focus();
      setStatus([message,pendingSync()]);
     }
    };
    const actions=document.createElement('div');
    actions.className='front-mod-item-actions';
    actions.append(button);
    if(entry.manifest&&entry.source==='local'&&catalog.workshopAvailable){
     const publish=document.createElement('button');
     publish.className='front-button front-secondary';
     publish.type='button';
     publish.disabled=changing||checking;
     publish.textContent=entry.publication||entry.workshopId?'Обновить публикацию'
      :entry.publicationChecked?'Опубликовать в Workshop':'Проверить публикацию';
     publish.onclick=()=>globalThis.openWorkshopPublish(entry,()=>validate(entry));
     actions.append(publish);
    }
    row.append(actions);
   }
   list.append(row);
  }
 }

 async function refresh(){
  if(changing||checking)return;
  const refreshButton=get('front-mod-refresh');
  checking=true;
  refreshButton.disabled=true;
  render();
  setStatus(['Проверяем моды…']);
  let message='';
  try{
   const result=await invoke('list_mods');
   catalog={...result,entries:checkedEntries(result.entries)};
   get('front-mod-workshop-note').hidden=result.workshopAvailable;
   const local=catalog.entries.filter(entry=>entry.source==='local'&&entry.manifest);
   if(result.workshopAvailable)await linkPublications(local);
   const keys=activeKeys(catalog.entries);
   if(keys.length!==enabled.length||keys.some((key,index)=>key!==enabled[index])){
    try{await saveEnabled(keys)}
    catch(error){console.warn('Mod preferences:',error);message='Не удалось сохранить список модов.'}
   }
   if(result.workshopAvailable)requestDownloads(catalog.entries);
   if(!message&&!catalog.entries.length&&!enabled.length)message='Моды пока не установлены.';
  }catch(error){
   message='Не удалось обновить список модов.';
   console.warn('Список модов',error);
  }finally{
   checking=false;
   refreshButton.disabled=false;
   render();
   setStatus([message,pendingSync()]);
  }
 }

 if(invoke){
  if(enabled.some(key=>workshopKey.test(key)))invoke('list_mods').then(result=>{
   if(result.workshopAvailable)requestDownloads(checkedEntries(result.entries));
  }).catch(error=>console.warn('Workshop restore:',error));
  get('front-mods').hidden=false;
  get('front-mod-refresh').onclick=refresh;
  for(const [id,command] of [['front-mod-folder','open_mods_folder'],['front-workshop','open_workshop']]){
   get(id).onclick=()=>invoke(command).catch(error=>{
    setStatus(['Не удалось открыть.',pendingSync()]);
    console.warn(error);
   });
  }
 }
 globalThis.gameMods={refresh,prepare,
  async scenarios(){return scenariosFrom(await enabledEntries())},
  model:type=>models.get(targets[type]??type),
  texture:target=>assets.textures.get(target),audio:target=>assets.audio.get(target)};

})();
