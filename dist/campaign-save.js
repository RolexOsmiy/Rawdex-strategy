'use strict';

// Preserve entity identity across orders, engagements, garrisons and control groups.
function encodeCampaignGraph(root){
 const ids=new Map(),nodes=[];
 const cached=new Set(['_phaseTimings','_pathCache','hubPaths','hubPathRevision','filteredHubPaths',
  '_edgeScan','_supplyFilters','_ownSupplyFilters','_attachRouteCache','_portWaterCache',
  '_seaRouteCache','_seaPetitionCache','_seaWaterCells','_waterRoutes','_raidCandidates','_raidTick']);
 function encode(value){
  if(typeof value==='number'&&!Number.isFinite(value))return ['number',String(value)];
  if(value==null||typeof value!=='object')return value;
  if(ids.has(value))return [ids.get(value)];
  const id=nodes.length;
  ids.set(value,id);nodes.push(null);
  if(value instanceof Map)nodes[id]=['map',[...value].map(([key,item])=>[encode(key),encode(item)])];
  else if(value instanceof Set)nodes[id]=['set',[...value].map(encode)];
  else{
   const entries=Object.entries(value).filter(([key,item])=>
    !cached.has(key)&&
    item!==undefined&&typeof item!=='function'&&!(item instanceof WeakMap||item instanceof WeakSet));
   nodes[id]=[Array.isArray(value)?'array':'object',entries.map(([key,item])=>[key,encode(item)])];
  }
  return [id];
 }
 encode(root);
 return nodes;
}

function decodeCampaignGraph(nodes){
 if(!Array.isArray(nodes)||!nodes.length)throw Error('Invalid save graph');
 const objects=nodes.map(([type])=>{
  switch(type){
   case 'map':return new Map();
   case 'set':return new Set();
   case 'array':return [];
   case 'object':return {};
   default:throw Error('Invalid save entity');
  }
 });
 function decode(value){
  if(!Array.isArray(value))return value;
  if(value[0]==='number')return Number(value[1]);
  if(!Number.isInteger(value[0])||!Object.hasOwn(objects,value[0]))throw Error('Invalid save reference');
  return objects[value[0]];
 }
 nodes.forEach(([type,entries],index)=>{
  const object=objects[index];
  if(type==='map')for(const [key,value] of entries)object.set(decode(key),decode(value));
  else if(type==='set')for(const value of entries)object.add(decode(value));
  else for(const [key,value] of entries)Object.defineProperty(object,key,{value:decode(value),writable:true,enumerable:true,configurable:true});
 });
 return objects[0];
}
