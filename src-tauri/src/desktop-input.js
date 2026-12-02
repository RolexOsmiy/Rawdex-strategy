'use strict';

(()=>{
 const editSelector='textarea, input:not([type]), input:is([type="number"],[type="text"],[type="search"]), [contenteditable]:not([contenteditable="false"])';
 const isEditing=target=>target instanceof Element&&!!target.closest(editSelector);
 const block=event=>{event.preventDefault();event.stopImmediatePropagation()};
 const browserKeys=new Set(['BrowserBack','BrowserForward','BrowserRefresh','BrowserSearch',
  'BrowserFavorites','BrowserHome','F5','F7','F12','ContextMenu']);
 const browserCommands=new Set(['f','g','h','j','l','n','o','p','r','s','t','u','w','0','+','-','=']);
 const editingCommands=new Set(['a','c','v','x','z','y']);

 window.addEventListener('keydown',event=>{
  const key=event.key.toLowerCase(),modifier=event.ctrlKey||event.metaKey;
  if(event.ctrlKey&&!event.altKey&&!event.metaKey&&!event.shiftKey&&/^(Digit|Numpad)[0-9]$/.test(event.code)){
   event.preventDefault();
   return;
  }
  if(event.code==='Tab'||event.key==='Tab'){
   block(event);
   if(event.shiftKey&&!modifier&&!event.altKey&&!event.repeat){
    window.__TAURI__.core.invoke('open_steam_overlay').catch(console.error);
   }
   return;
  }
  if(event.key==='Escape'&&CSS.supports('selector(select:open)')&&document.querySelector('select:open')){
   // Let the picker close before the surrounding game menu handles Escape.
   event.stopImmediatePropagation();
   return;
  }
  if(browserKeys.has(event.key)||(event.shiftKey&&event.key==='F10')||
     (event.altKey&&['ArrowLeft','ArrowRight','Home'].includes(event.key))||
     (event.ctrlKey&&event.shiftKey&&['i','c','j','k','delete'].includes(key))||
     (modifier&&(browserCommands.has(key)||editingCommands.has(key)&&!isEditing(event.target)))){
   block(event);
  }
 },true);

 window.addEventListener('contextmenu',event=>event.preventDefault(),true);
 window.addEventListener('selectstart',event=>{if(!isEditing(event.target))event.preventDefault()},true);
 for(const type of ['dragstart','dragover','drop','auxclick']){
  window.addEventListener(type,event=>event.preventDefault(),true);
 }
 window.addEventListener('pointerdown',event=>{if(event.button===1)event.preventDefault()},true);
 window.addEventListener('click',event=>{
  if((event.ctrlKey||event.shiftKey||event.altKey||event.metaKey)&&event.target instanceof Element&&
     event.target.closest('a[href]'))block(event);
 },true);
 window.addEventListener('wheel',event=>{if(event.ctrlKey)event.preventDefault()},{capture:true,passive:false});
 window.addEventListener('invalid',event=>event.preventDefault(),true);

 document.addEventListener('DOMContentLoaded',()=>{
  document.documentElement.classList.add('desktop-game');
  const tooltip=document.createElement('div');
  tooltip.className='desktop-tooltip';
  tooltip.setAttribute('role','tooltip');
  tooltip.hidden=true;
  let owner=null,caption='',timer=0,position;
  const observer=new MutationObserver(()=>{
   const title=owner?.getAttribute('title');
   if(title===null){clear();return}
   if(title){
    caption=title;
    owner.title='';
    if(!tooltip.hidden)show();
   }
  });

  function clear(){
   clearTimeout(timer);
   observer.disconnect();
   if(owner?.getAttribute('title')==='')owner.title=caption;
   owner=null;
   tooltip.hidden=true;
  }
  function show(){
   if(!owner?.isConnected)return;
   tooltip.textContent=caption;
   (owner.closest('dialog[open]')??document.body).append(tooltip);
   tooltip.hidden=false;
   const {width,height}=tooltip.getBoundingClientRect();
   tooltip.style.left=Math.max(8,Math.min(position.x+14,innerWidth-width-8))+'px';
   tooltip.style.top=Math.max(8,position.y+20+height<=innerHeight?position.y+20:position.y-height-12)+'px';
  }
  document.addEventListener('pointerover',event=>{
   if(event.pointerType==='touch'||!(event.target instanceof Element))return;
   const target=event.target.closest('[title]');
   if(target===owner)return;
   clear();
   if(!target?.getAttribute('title'))return;
   owner=target;
   caption=owner.getAttribute('title');
   position={x:event.clientX,y:event.clientY};
   owner.setAttribute('title','');
   observer.observe(owner,{attributes:true,attributeFilter:['title']});
   timer=setTimeout(show,500);
  },true);
  document.addEventListener('pointerout',event=>{
   if(owner&&(!(event.relatedTarget instanceof Node)||!owner.contains(event.relatedTarget)))clear();
  },true);
  window.addEventListener('blur',clear);
 },{once:true});
})();
