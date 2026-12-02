'use strict';

const MOD_RULE_LIMITS=Object.freeze({
 ...Object.fromEntries(['city','grain','wood','iron','cloth','port'].map(key=>['cost.'+key,[1,5000]])),
 ...Object.fromEntries(['city','grain','wood','iron','cloth','armory'].map(key=>['jobs.'+key,[0,1000]])),
 ...Object.fromEntries(['grain','wood','iron','cloth'].map(key=>['trade.'+key,[1,100]])),
 ...Object.fromEntries(['grain','wood','iron','cloth'].flatMap(key=>['field','forest','mountain'].map(land=>['production.'+key+'.'+land,[1,200]]))),
 'start.gold':[25,10000],'start.rivalGold':[25,10000],'start.population':[200,1800],
 'economy.tax':[0,300],'economy.growth':[0,4,.01],'economy.vassalShare':[.05,.95,.01],
 'domain.duchy':[1,40],'domain.kingdom':[1,60],'domain.empire':[1,100],
 'military.recruitGold':[1,500],'military.recruitIron':[0,80],'military.recruitCloth':[0,80],
 'military.upkeep':[0,.2,.001],'military.bridgeDefense':[0,.65,.01],
 'military.shipGold':[1,3000],'military.shipWood':[0,400],'military.shipIron':[0,400],
 'ai.pace':[.35,2.5,.01],
 'victory.economicShare':[.1,1.5,.01],'victory.tradeHold':[30,1800],
 'victory.diplomaticHold':[30,1800],'victory.minTime':[30,3600],'victory.stability':[30,100],
 'victory.baseIncome':[10,5000],'victory.turnover':[50,50000],'victory.partners':[1,10],'victory.allies':[1,10]
});

const modRecord=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&
 (Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null);
function modCheck(valid){if(!valid)throw Error('mod_content_invalid')}
function modText(value,max){
 return typeof value==='string'&&value.trim().length>0&&value.length<=max&&!/[<>&"'\p{Cc}]/u.test(value);
}
function checkedModRules(rules={}){
 modCheck(modRecord(rules)&&Object.keys(rules).length<=128);
 const result={};
 for(const [key,value] of Object.entries(rules)){
  const bounds=Object.hasOwn(MOD_RULE_LIMITS,key)&&MOD_RULE_LIMITS[key];
  modCheck(bounds&&Number.isFinite(value)&&value>=bounds[0]&&value<=bounds[1]&&(bounds[2]||Number.isInteger(value)));
  result[key]=value;
 }
 return result;
}
function checkedModScenario(scenario){
 modCheck(modRecord(scenario)&&Object.keys(scenario).every(key=>['id','base','title','subtitle','startDate','regions','starts'].includes(key)));
 const {id,base,title,subtitle,startDate,regions={},starts=[]}=scenario;
 modCheck(typeof id==='string'&&/^[a-z0-9_-]{1,48}$/.test(id)&&['baltic','mediterranean'].includes(base));
 modCheck(modText(title,80)&&(subtitle===undefined||modText(subtitle,180)));
 modCheck(modRecord(startDate)&&Object.keys(startDate).every(key=>['year','month','day','era'].includes(key))&&
  startDate.year<=9999&&Number.isFinite(campaignEpoch(startDate)));
 modCheck(modRecord(regions)&&Object.keys(regions).length<=160&&Array.isArray(starts)&&starts.length<=8);
 const regionKey=key=>modText(key,96)&&!['__proto__','constructor','prototype'].includes(key);
 const locations={};
 for(const [key,record] of Object.entries(regions)){
  modCheck(regionKey(key)&&modRecord(record)&&Object.keys(record).length>0&&
   Object.keys(record).every(field=>['name','city'].includes(field)&&modText(record[field],72)));
  locations[key]={...record};
 }
 const recommended=starts.map(start=>{
  modCheck(modRecord(start)&&Object.keys(start).every(key=>['region','title','brief','rivals'].includes(key))&&
   regionKey(start.region)&&modText(start.title,80)&&modText(start.brief,180));
  const rivals=start.rivals??[];
  modCheck(Array.isArray(rivals)&&rivals.length<=12&&rivals.every(key=>regionKey(key)&&key!==start.region)&&new Set(rivals).size===rivals.length);
  return {region:start.region,title:start.title,brief:start.brief,rivals:[...rivals]};
 });
 modCheck(new Set(recommended.map(start=>start.region)).size===recommended.length);
 return {id,base,title,subtitle:subtitle??'',startDate:{...startDate},regions:locations,starts:recommended};
}
function checkedModManifest(manifest){
 const rules=checkedModRules(manifest.rules);
 modCheck(manifest.scenarios===undefined||Array.isArray(manifest.scenarios)&&manifest.scenarios.length<=8);
 const scenarios=(manifest.scenarios??[]).map(checkedModScenario);
 modCheck(new Set(scenarios.map(scenario=>scenario.id)).size===scenarios.length);
 return {...manifest,models:manifest.models??{},textures:manifest.textures??{},audio:manifest.audio??{},rules,scenarios};
}
function modRule(key,fallback){
 return globalThis.campaignModSetup?.rules?.[key]??fallback;
}
globalThis.campaignModRule=modRule;
function checkedModSession(raw){
 modCheck(modRecord(raw)&&Object.keys(raw).every(key=>['rules','scenario','scenarioId'].includes(key)));
 const rules=checkedModRules(raw.rules),scenario=raw.scenario?checkedModScenario(raw.scenario):null;
 const scenarioId=raw.scenarioId??null;
 modCheck(scenario?(typeof scenarioId==='string'&&/^mod:[a-z0-9_-]{1,80}:[a-z0-9_-]{1,48}$/.test(scenarioId)&&
  scenarioId.endsWith(':'+scenario.id)):scenarioId===null);
 return {rules,scenario,scenarioId};
}
function checkedModWave(bytes){
 const data=new DataView(bytes),fourcc=(i,key)=>[...key].every((ch,n)=>data.getUint8(i+n)===ch.charCodeAt(0));
 modCheck(data.byteLength>=44&&fourcc(0,'RIFF')&&fourcc(8,'WAVE')&&data.getUint32(4,true)===data.byteLength-8);
 let sampleRate=0,frameSize=0,sampleBytes=0;
 for(let offset=12;offset+8<=data.byteLength;){
  const count=data.getUint32(offset+4,true),at=offset+8;
  modCheck(at+count<=data.byteLength);
  if(fourcc(offset,'fmt ')){
   modCheck(!sampleRate&&count>=16&&data.getUint16(at,true)===1);
   const channels=data.getUint16(at+2,true);
   sampleRate=data.getUint32(at+4,true);frameSize=data.getUint16(at+12,true);
   modCheck([1,2].includes(channels)&&sampleRate>=8000&&sampleRate<=48000&&data.getUint16(at+14,true)===16&&
    frameSize===channels*2&&data.getUint32(at+8,true)===sampleRate*frameSize);
  }else if(fourcc(offset,'data')){
   modCheck(!sampleBytes&&count>0);sampleBytes=count;
  }
  offset=at+count+(count&1);
 }
 modCheck(sampleRate&&sampleBytes>0&&sampleBytes%frameSize===0&&sampleBytes<=sampleRate*frameSize*10);
}
