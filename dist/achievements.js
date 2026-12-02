'use strict';

function attachCampaignAchievements(state, map, reachesSea, submit = globalThis.submitSteamAchievements) {
 if(!submit)return;
 const progress=state.achievementProgress??={
  earned:new Set(),markets:new Set(),tradedBy:new Set(),peace:new Set(),fedCities:new Map(),
  conquered:new Set(),promoted:new Set(),domainTime:0,tradeBalance:0,profitableMonths:0,
  tradeMonth:Math.floor(state.economy.seconds/CAMPAIGN_MONTH),partialMonth:state.economy.seconds%CAMPAIGN_MONTH!==0,
  militaryRecruit:false,tradeInvestment:false,offensiveWar:false
 };
 let scheduled=false, win=null;
 function flush(){
  if(scheduled)return;
  scheduled=true;
  queueMicrotask(()=>{
   scheduled=false;
   submit([...progress.earned],win);
   win=null;
  });
 }
 function earn(id){
  const key='ACH_'+id;
  if(progress.earned.has(key))return;
  progress.earned.add(key);
  flush();
 }
 function houseMilestones(){
  if(progress.militaryRecruit&&progress.tradeInvestment)earn('VASSAL_SWORD_AND_PURSE');
 }
 function houseRank(house,visited){
  if(house?.owner!=='you')return;
  visited.add(house.id);
  if(progress.conquered.has(house.id)&&progress.promoted.has(house.id))earn('VASSAL_PRINCE_IN_OWN_RIGHT');
 }
 function tradeMonth(time){
  const month=Math.floor(time/CAMPAIGN_MONTH);
  if(month<=progress.tradeMonth)return;
  progress.profitableMonths=!progress.partialMonth&&progress.tradeBalance>0
   ? progress.profitableMonths+1 : 0;
  if(progress.profitableMonths>=3&&progress.tradedBy.size>=2)earn('TRADE_MERCHANT_LEAGUE');
  if(month>progress.tradeMonth+1)progress.profitableMonths=0;
  progress.tradeMonth=month;
  progress.tradeBalance=0;
  progress.partialMonth=false;
 }
 state.achievementEvents={
  build(region,building,upgraded=false){
   if(region.owner!=='you')return;
   if(!upgraded&&building.type==='city')earn('CITY_FIRST_STONE');
   const house=vassalFor(state,region);
   if(building.product&&house&&vassalSpecialization(house)==='trade'){
    progress.tradeInvestment=true;
    houseMilestones();
   }
  },
  recruit(order){
   const house=vassalById(state,order.vassalId,order.owner);
   if(house?.owner==='you'&&vassalSpecialization(house)==='military'){
    progress.militaryRecruit=true;
    houseMilestones();
   }
  },
  newVassal(house){if(house.owner==='you')earn('VASSAL_NEW_BANNER')},
  capture(house){houseRank(house,progress.conquered)},
  promote(house){houseRank(house,progress.promoted)},
  war(attacker,defensive){
   if(attacker==='you'&&!defensive)progress.offensiveWar=true;
  },
  peace(owner,other){
   if(owner==='you'||other==='you')progress.peace.add(owner==='you'?other:owner);
  },
  alliance(a,b){
   if(a!=='you'&&b!=='you')return;
   const partner=a==='you'?b:a;
   if(campaignFrontiers(state).get('you')?.has(partner))earn('DIPLO_NEIGHBORS_PACT');
   if(progress.peace.has(partner))earn('DIPLO_FOES_TO_ALLIES');
  },
  battle(battle,winner){
   if(winner!=='you')return;
   const first=battle.ownerA==='you';
   if(battle.startedInField){
    earn('WAR_FIRST_BATTLE');
    const ours=first?battle.initialA:battle.initialB,theirs=first?battle.initialB:battle.initialA;
    if(ours>0&&theirs>=ours*1.5)earn('WAR_AGAINST_THE_ODDS');
   }
   if(first?battle.usedBridgeA:battle.usedBridgeB)earn('WAR_HOLD_THE_BRIDGE');
  },
  delivered(ship){
   if(shipmentOwner(ship)!=='you')return;
   const trade=ship.kind==='export'||ship.kind==='import'&&!ship.domesticPurchase;
   if(trade){
    tradeMonth(state.economy.seconds);
    const sale=ship.kind==='export',value=sale?ship.realmRevenue:ship.value;
    if(value>0){
     progress.tradeBalance+=sale?value:-value;
     progress.tradedBy.add(ship.mode==='sea'?'sea':'land');
     if(sale){
      earn('TRADE_FIRST_DEAL');
      if(ship.buyer&&ship.buyer!=='you')progress.markets.add(ship.buyer);
      if(progress.markets.size>=3)earn('TRADE_THREE_MARKETS');
     }
    }
   }
   if(ship.mode!=='sea')return;
   if(trade)earn('SEA_FIRST_VOYAGE');
   if(reachesSea(ship))earn('SEA_RIVER_TO_SEA');
   if(ship.escortDefendedCargo)earn('SEA_UNDER_ESCORT');
  },
  tick(dt,lands,capacity){
   tradeMonth(state.economy.seconds);
   const fed=progress.fedCities,active=new Set();
   let direct=0,domainFed=true,full=0;
   for(const land of lands){
    if(land.owner!=='you'||land.awaitingAdministration)continue;
    const supplied=(state.economy.granaries?.get(land.id)?.fed??0)>=.999;
    if(!vassalFor(state,land)){direct++;domainFed&&=supplied}
    if(!supplied||progress.earned.has('ACH_CITY_WELL_FED'))continue;
    for(const city of land.buildings){
     if(city.type!=='city'||city.housingClosed||!(city.population>0))continue;
     active.add(city);
     const time=(fed.get(city)??0)+dt;
     fed.set(city,time);
     if(time>=CAMPAIGN_MONTH)full++;
    }
   }
   for(const city of fed.keys())if(!active.has(city))fed.delete(city);
   if(full>=3)earn('CITY_WELL_FED');
   if(direct>=5&&direct<=capacity&&domainFed){
    progress.domainTime+=dt;
    if(progress.domainTime>=3*CAMPAIGN_MONTH)earn('CITY_ORDERLY_DOMAIN');
   }else progress.domainTime=0;
  },
  victory(result){
   if(result.owner!=='you')return;
   if(result.path==='diplomacy'&&state.achievementCampaignId&&!progress.offensiveWar)earn('DIPLO_PEACEFUL_CROWN');
   win={campaignId:state.achievementCampaignId??null,map,path:result.path,
    startingRivals:state.campaign.recap?.setup?.rivalIds?.length??0};
   flush();
  }
 };
 if(progress.earned.size)flush();
}
