'use strict';

// These classic scripts share bindings. Fetch concurrently, execute in dependency order.
// A per-page-load stamp defeats stale browser caches mixing old and new scripts.
const GAME_SCRIPT_STAMP=Date.now();
globalThis.__gameScriptStamp=GAME_SCRIPT_STAMP;
globalThis.loadCampaign = async (entry, progress, scenarioId=null, saved=null) => {
 const setup=await globalThis.gameMods?.prepare(scenarioId,saved);
 if(setup?.scenario&&setup.scenario.base!==entry.id)throw Error('Сохранённый сценарий несовместим с картой.');
 const epoch=campaignEpoch(setup?.scenario?.startDate??entry.startDate);
 if(!Number.isFinite(epoch))throw new Error('У карты неверная дата начала.');
 globalThis.CAMPAIGN_EPOCH=epoch;
 const folder=entry.folder;
 const extras=[...(entry.extras||[])];
 const data=['map-data.js','terrain-mesh.js','terrain-relief.js','parcel-data.js','road-data.js','river-data.js'].map(file=>folder+file);
 const files=[...extras,...data,'campaign-save.js','achievements.js','historical-identities.js','logic.js','transport.js','strategy.js','rivers.js','diplomatic-atlas.js','fog-of-war.js','gpu/paper-edge.js','gpu/map-renderer.js','gpu/river-surface.js','gpu/model-materials.js','gpu/political-borders.js'];
 if(entry.id==='baltic')files.push('gpu/warsaw-visuals.js');
 function load(path){
  return new Promise((resolve,reject)=>{
   const tag=document.createElement('script');
   tag.async=false;tag.src=path+'?v='+GAME_SCRIPT_STAMP;
   tag.onload=resolve;
   tag.onerror=()=>reject(new Error('Не удалось загрузить файлы карты. Проверьте соединение и повторите попытку.'));
   document.head.appendChild(tag);
  });
 }
 let loaded=0;
 await Promise.all(files.map(path=>load(path).then(()=>{
  loaded++;
  progress(5+Math.round(loaded/files.length*58),'Границы, земли и дороги');
 })));
 if(setup?.scenario){
  const keys=new Set(HISTORICAL_REGIONS.map(region=>region.key));
  for(const key of [...Object.keys(setup.scenario.regions),...setup.scenario.starts.flatMap(start=>[start.region,...start.rivals])])
   if(!keys.has(key))throw Error('Неизвестный регион сценария · '+key);
 }
 await load('gpu/start.js');
};
