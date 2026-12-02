'use strict';
// Playable map registry. The menu cards, the front shell and the loader all read
// from here, so adding a map means adding one entry plus its data files.
globalThis.BALTIC_MAPS=[
 {
  id:'baltic',
  title:'Речь Посполитая',
  startDate:{year:1619,month:1,day:1},
  subtitle:'Балтийские порты и земли Восточной Европы',
  card:'front-map-baltic',
  folder:'',
  extras:[]
 },
 {
  id:'mediterranean',
  title:'Средиземноморье',
  startDate:{year:753,month:4,day:21,era:'BCE'},
  subtitle:'Морские пути от Иберии до Леванта',
  card:'front-map-med',
  folder:'maps/mediterranean/',
  extras:['mediterranean/navigation.js','maps/mediterranean/scenario.js','maps/mediterranean/andalusia.js']
 }
];

function utcCampaignDate(year,month,day){
 const date=new Date(0);
 date.setUTCFullYear(year,month,day);
 return date;
}

function campaignEpoch(startDate){
 const {year,month,day,era='CE'}=startDate??{};
 const astronomicalYear=era==='BCE'?1-year:year;
 if(!Number.isInteger(year)||year<1||!Number.isInteger(month)||!Number.isInteger(day)||
    (era!=='CE'&&era!=='BCE'))return NaN;
 const date=utcCampaignDate(astronomicalYear,month-1,day);
 return date.getUTCFullYear()===astronomicalYear&&date.getUTCMonth()===month-1&&
  date.getUTCDate()===day?date.getTime():NaN;
}
