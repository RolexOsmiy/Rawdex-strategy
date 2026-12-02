'use strict';

(() => {
 const invoke=globalThis.__TAURI__?.core?.invoke;
 if(!invoke)return;
 const earned=new Set(),wins=[];
 const names={
  ACH_CITY_FIRST_STONE:["First Stone","Первый камень"],
  ACH_CITY_WELL_FED:["Well-Fed Cities","Сытые города"],
  ACH_CITY_ORDERLY_DOMAIN:["An Orderly Domain","Порядок в домене"],
  ACH_TRADE_FIRST_DEAL:["First Deal","Первая сделка"],
  ACH_TRADE_THREE_MARKETS:["Three Markets","Три рынка"],
  ACH_TRADE_MERCHANT_LEAGUE:["Merchant League","Купеческая лига"],
  ACH_DIPLO_NEIGHBORS_PACT:["A Neighborly Pact","Соседский договор"],
  ACH_DIPLO_FOES_TO_ALLIES:["From Foes to Allies","Из врагов в союзники"],
  ACH_DIPLO_PEACEFUL_CROWN:["The Peaceful Crown","Мирная корона"],
  ACH_WAR_FIRST_BATTLE:["Baptism by Battle","Крещение боем"],
  ACH_WAR_HOLD_THE_BRIDGE:["Hold the Bridge","Держать мост"],
  ACH_WAR_AGAINST_THE_ODDS:["Against the Odds","Против перевеса"],
  ACH_SEA_FIRST_VOYAGE:["Maiden Voyage","Первый рейс"],
  ACH_SEA_RIVER_TO_SEA:["From River to Sea","Из реки в море"],
  ACH_SEA_UNDER_ESCORT:["Under Escort","Под охраной"],
  ACH_VASSAL_NEW_BANNER:["Under a New Banner","Под новым знаменем"],
  ACH_VASSAL_SWORD_AND_PURSE:["Sword and Purse","Меч и кошель"],
  ACH_VASSAL_PRINCE_IN_OWN_RIGHT:["A Prince in His Own Right","Сам себе князь"],
  ACH_CROWN_FIRST_VICTORY:["First Crown","Первая корона"],
  ACH_CROWN_TWO_MAPS:["Two Maps, Two Crowns","Две карты, две короны"],
  ACH_CROWN_THREE_PATHS:["Three Roads to the Crown","Три пути к короне"],
 };
 const notice=document.getElementById('achievement-notice');
 const queue=[];
 let noticeTimer;
 function showNext(){
  if(noticeTimer||!queue.length||document.hidden)return;
  const id=queue.shift(),labels=names[id];
  const russian=document.documentElement.lang==='ru';
  notice.querySelector('.achievement-caption').textContent=russian?'Достижение получено':'Achievement unlocked';
  notice.querySelector('.achievement-name').textContent=labels[russian?1:0];
  notice.hidden=false;
  notice.showPopover?.();
  noticeTimer=setTimeout(()=>{
   notice.hidePopover?.();
   notice.hidden=true;
   noticeTimer=setTimeout(()=>{noticeTimer=null;showNext()},280);
  },4200);
 }
 document.addEventListener('visibilitychange',showNext);
 let timer,busy=false;
 async function sync(){
  if(busy)return;
  busy=true;
  const ids=[...earned],win=wins[0]??null;
  try{
   const result=await invoke('sync_achievements',{earned:ids,win});
   for(const id of result?.unlocked||[])if(Object.hasOwn(names,id))queue.push(id);
   showNext();
   for(const id of ids)earned.delete(id);
   if(win)wins.shift();
  }catch(error){console.warn('Steam achievements:',error)}
  finally{busy=false}
  clearTimeout(timer);
  timer=setTimeout(sync,earned.size||wins.length?3000:60000);
 }
 globalThis.submitSteamAchievements=(ids,win)=>{
  for(const id of ids)earned.add(id);
  if(win)wins.push(win);
  clearTimeout(timer);
  timer=setTimeout(sync,0);
 };
 sync();
})();
