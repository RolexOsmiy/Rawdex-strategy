'use strict';

const CAMPAIGN_FOG_INK='rgba(20,31,43,.66)';
const UNIT_SIGHT={caravan:16,merchant:24,army:32,warship:40};
const SIGHT_DIRECTIONS=Array.from({length:8},(_,index)=>{
 const angle=index*Math.PI/4;
 return [Math.cos(angle),Math.sin(angle)];
});

class CampaignFog {
 constructor(width,height,shapes){
  Object.assign(this,{width,height,shapes,revision:0,landRevision:0,intelRevision:0});
  this.canvas=document.createElement('canvas');
  this.canvas.width=512;
  this.canvas.height=Math.ceil(512*height/width);
  this.brush=this.canvas.getContext('2d',{willReadFrequently:true});
  this.visible=null;
  this.explored=new Set();
  this.knownOwners=new Set();
 }
 seesRegion(id){return !this.visible||this.visible.has(id)}
 seesPoint(x,z){
  if(!this.visible)return true;
  const {width,height}=this.canvas;
  const px=Math.floor(x*width/this.width),pz=Math.floor(z*height/this.height);
  return px>=0&&pz>=0&&px<width&&pz<height&&this.pixels[(pz*width+px)*4+3]<52;
 }
 knowsOwner(owner){return owner==='you'||this.knownOwners.has(owner)}
 seesActor(owner,point){return owner==='you'||this.knowsOwner(owner)&&this.seesPoint(point.x,point.z)}
 update(state){
  const active=state.started&&!state.defeated, tick=state.economy?.seconds;
  const reset=this.state!==state;
  if(!reset&&this.tick===tick&&this.active===active)return false;
  if(reset||!active){
   this.explored.clear();this.knownOwners.clear();this.intelRevision++;
  }
  Object.assign(this,{state,tick,active});
  const visible=active?new Set():null,land=new Set(),sources=new Map(),unitSources=new Map();
  if(visible){
   const reveal=(point,radius,units=false)=>{
    if(!point||!Number.isFinite(point.x)||!Number.isFinite(point.z))return;
    const x=Math.round(point.x/4)*4,z=Math.round(point.z/4)*4,key=x+','+z+','+radius;
    const area=[x,z,radius];
    sources.set(key,area);
    if(units)unitSources.set(key,area);
   };
   const friendly=new Set(['you',...campaignAllies(state,'you')]);
   for(const region of state.regions){
    if(!friendly.has(region.owner))continue;
    land.add(region.id);
    if(region.owner==='you'){
     for(const id of region.adj)land.add(id);
     if(region.coast)reveal(region.slots[0],64);
    }
   }
   for(const unit of [...(state.armyMoves||[]),...(state.fieldArmies||[])]){
    if(unit.owner!=='you'||unit.troops<=0)continue;
    const point=unit.path?.length>1?pointOnRoute(unit.path,armyMarchElapsed(unit,0)/unit.duration):unit.location?.point;
    reveal(point,UNIT_SIGHT.army,true);
   }
   for(const ship of state.warships||[])if(ship.owner==='you')
    reveal(navalVisualPose(ship,0).point,UNIT_SIGHT.warship,true);
   for(const ship of state.economy?.shipments||[]){
    if(shipmentOwner(ship)!=='you'||ship.path?.length<2||!ship.path||!(ship.duration>0))continue;
    const fraction=Math.min(1,Math.max(0,ship.elapsed/ship.duration));
    const point=pointOnRoute(ship.path,fraction),along=routeDistanceAt(ship.path,fraction);
    const afloat=ship.mode==='sea'&&along>=(ship.seaStart??ship.path.seaStart)&&along<=(ship.seaEnd??ship.path.seaEnd);
    reveal(point,afloat?UNIT_SIGHT.merchant:UNIT_SIGHT.caravan,true);
   }
   const known=this.knownOwners.size;
   const discover=region=>{if(region&&region.owner!=='neutral')this.knownOwners.add(region.owner)};
   for(const id of land){visible.add(id);this.explored.add(id)}
   for(const [x,z,radius] of unitSources.values()){
    const reach=radius*.82;
    discover(regionAt(state.regions,x,z));
    for(const [dx,dz] of SIGHT_DIRECTIONS)discover(regionAt(state.regions,x+dx*reach,z+dz*reach));
   }
   for(const region of state.regions){
    const seat=region.slots[0];
    if(!visible.has(region.id)&&seat){
     for(const [x,z,radius] of unitSources.values())if((x-seat.x)**2+(z-seat.z)**2<=(radius*.82)**2){
      visible.add(region.id);
      break;
     }
    }
    if(visible.has(region.id))discover(region);
   }
   if(this.knownOwners.size!==known)this.intelRevision++;
  }
  const old=this.visible;
  const changed=!!old!==!!visible||!!visible&&(visible.size!==old.size||[...visible].some(id=>!old.has(id)));
  const landChanged=!this.land||land.size!==this.land.size||[...land].some(id=>!this.land.has(id));
  const sourcesKey=[...sources.keys()].sort().join('|');
  if(!reset&&!changed&&!landChanged&&sourcesKey===this.sourcesKey&&this.revision)return false;
  this.visible=visible;
  this.land=land;
  this.sourcesKey=sourcesKey;
  if(changed)this.landRevision++;
  this.paint(sources.values());
  this.revision++;
  return changed;
 }
 paint(sources){
  const {width,height}=this.canvas,ctx=this.brush;
  ctx.clearRect(0,0,width,height);
  if(this.visible){
   ctx.fillStyle=CAMPAIGN_FOG_INK;
   ctx.fillRect(0,0,width,height);
   ctx.save();
   ctx.scale(width/this.width,height/this.height);
   ctx.globalCompositeOperation='destination-out';
   ctx.fillStyle='white';
   ctx.globalAlpha=.43;
   for(const id of this.explored)if(!this.land.has(id)&&this.shapes.has(id))ctx.fill(this.shapes.get(id),'evenodd');
   ctx.globalAlpha=1;
   for(const id of this.land)if(this.shapes.has(id))ctx.fill(this.shapes.get(id),'evenodd');
   for(const [x,z,radius] of sources){
    const fade=ctx.createRadialGradient(x,z,radius*.73,x,z,radius);
    fade.addColorStop(0,'white');fade.addColorStop(1,'transparent');
    ctx.fillStyle=fade;
    ctx.fillRect(x-radius,z-radius,radius*2,radius*2);
   }
   ctx.restore();
  }
  this.pixels=ctx.getImageData(0,0,width,height).data;
 }
}

function installCampaignFog(shaders){
 const apply=(source,point)=>source.replace('@fragment',`
@group(1) @binding(18) var campaignFogMask: texture_2d<f32>;
fn campaignFog(color: vec4<f32>, world: vec2<f32>) -> vec4<f32> {
    let uv = world / constants.values[9].xy;
    let cover = textureSample(campaignFogMask, sample1_, clamp(uv, vec2(0f), vec2(1f))).a;
    return vec4<f32>(mix(color.rgb, vec3<f32>(0.0784, 0.1216, 0.1686), cover), color.a);
}
@fragment`).replace(/return FragmentOutput\((.+)\);/g,`return FragmentOutput(campaignFog($1, ${point}));`);
 const {world,forest}=shaders.programs;
 world.frag=apply(world.frag,'vWorld');
 forest.frag=apply(forest.frag,'vTreePos');
}
