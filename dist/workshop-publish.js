'use strict';

(() => {
 const invoke=globalThis.__TAURI__?.core?.invoke,Channel=globalThis.__TAURI__?.core?.Channel;
 if(!invoke||!Channel)return;
 const get=id=>document.getElementById(id);
 const dialog=get('workshop-publish'),form=get('workshop-publish-form'),submit=get('workshop-publish-submit');
 const cancel=get('workshop-publish-cancel'),openPage=get('workshop-publish-open'),agreement=get('workshop-accept-agreement');
 const title=get('workshop-title'),description=get('workshop-description'),visibility=get('workshop-visibility');
 const tags=get('workshop-tags'),file=get('workshop-preview'),preview=get('workshop-preview-image'),note=get('workshop-change');
 const status=get('workshop-publish-status'),bar=get('workshop-upload-progress'),item=get('workshop-publish-id');
 const problems={
  workshop_unavailable:'Steam Workshop недоступен. Запустите игру с её App ID в Steam.',
  workshop_project_invalid:'Повреждён файл связи с опубликованным модом.',
  workshop_lookup_failed:'Steam не подтвердил список публикаций. Повторите проверку позже.',
  workshop_lookup_ambiguous:'В Steam найдено несколько подходящих публикаций. Откройте исходную папку мода со связью Workshop.',
  workshop_preview_required:'Выберите обложку для первой публикации.',
  workshop_preview_too_large:'Обложка должна быть меньше 1 МБ.',
  workshop_preview_invalid:'Выберите корректное изображение PNG или JPG.',
  workshop_text_invalid:'Проверьте длину названия, описания и списка изменений.',
  workshop_tags_invalid:'Укажите до десяти коротких тегов латиницей через запятую.',
  workshop_create_timeout:'Steam ещё не вернул ID. Подождите и заново откройте форму перед повтором.',
  workshop_upload_timeout:'Steam не подтвердил загрузку вовремя. Проверьте страницу мода перед повтором.',
  workshop_upload_interrupted:'Steam прервал загрузку.',
  workshop_busy:'Уже идёт другая публикация.',
  workshop_sdk_rejected:'Steam отклонил параметры публикации. Проверьте настройки Workshop и квоту Steam Cloud.',
  manifest_missing:'В папке мода отсутствует mod.json.',
  manifest_invalid:'Проверьте содержимое mod.json.',
  manifest_version:'Версия формата мода не поддерживается.',
  model_unavailable:'Файл модели недоступен или превышает 8 МБ.',
  model_invalid:'Неподдерживаемая модель GLB.',
  mod_unavailable:'Папка мода недоступна.'
 };
 const stages={checking:'Проверяем файлы мода…',creating:'Создаём страницу в Steam…',preparing:'Steam готовит файлы…',
  uploading:'Загружаем файлы мода…',uploading_preview:'Загружаем обложку…',finishing:'Steam применяет изменения…'};
 const errorText=error=>problems[error]??(error?.message||String(error));
 let current=null,previewUrl=null,busy=false;
 function message(text){status.textContent=text}
 function setItem(id){
  current.id=id;
  item.hidden=!id;
  item.textContent=id?'Workshop ID '+id:'';
  openPage.hidden=!id;
  get('workshop-change-field').hidden=!id;
  submit.textContent=id?'Обновить публикацию':'Опубликовать';
 }
 function controls(){
  for(const input of [title,description,visibility,tags,file,note,cancel])input.disabled=busy;
  submit.disabled=busy||!current?.ready;
 }
 function clearPreview(){
  if(previewUrl)URL.revokeObjectURL(previewUrl);
  previewUrl=null;preview.removeAttribute('src');preview.hidden=true;
 }
 file.onchange=()=>{
  clearPreview();
  const selected=file.files[0];
  if(!selected)return;
  if(selected.size>=1024*1024){message(problems.workshop_preview_too_large);file.value='';return}
  if(!['image/png','image/jpeg'].includes(selected.type)){message(problems.workshop_preview_invalid);file.value='';return}
  previewUrl=URL.createObjectURL(selected);
  preview.src=previewUrl;preview.hidden=false;message('');
 };
 preview.onerror=()=>{clearPreview();file.value='';message(problems.workshop_preview_invalid)};
 cancel.onclick=()=>{if(!busy)dialog.close()};
 dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault()});
 dialog.addEventListener('close',()=>{current=null;clearPreview()});
 openPage.onclick=()=>invoke('open_workshop_item',{itemId:current.id}).catch(error=>message(errorText(error)));
 agreement.onclick=()=>invoke('open_workshop_agreement').catch(error=>message(errorText(error)));

 globalThis.openWorkshopPublish=async(entry,verify)=>{
  form.reset();clearPreview();
  current={entry,verify,ready:false,id:null,published:false};
  const session=current;
  title.value=entry.manifest.name;tags.value='Models';
  setItem(null);controls();bar.hidden=true;agreement.hidden=true;
  message('Проверяем опубликованную версию…');
  dialog.showModal();
  try{
   const saved=await invoke('workshop_project',{key:entry.key});
   if(current!==session)return;
   if(saved?.draft){
    title.value=saved.draft.title;description.value=saved.draft.description;
    tags.value=saved.draft.tags.join(', ');visibility.value=saved.draft.visibility;
    setItem(saved.itemId);session.published=saved.published;
   }
   session.ready=true;
   message(session.published?'При обновлении можно оставить текущую обложку.':'Выберите обложку для первой публикации.');
  }catch(error){if(current===session)message(errorText(error))}
  finally{if(current===session)controls()}
 };
 form.onsubmit=async event=>{
  event.preventDefault();
  if(!current?.ready||busy)return;
  const session=current,selected=file.files[0];
  if(!session.published&&!selected){message(problems.workshop_preview_required);file.focus();return}
  const encoder=new TextEncoder();
  if(!title.value.trim()||encoder.encode(title.value.trim()).length>128||
     encoder.encode(description.value.trim()).length>4096||encoder.encode(note.value.trim()).length>1024){
   message(problems.workshop_text_invalid);return;
  }
  busy=true;controls();agreement.hidden=true;
  bar.hidden=false;bar.removeAttribute('value');
  message(stages.checking);
  try{
   await session.verify();
   const progress=new Channel();
   progress.onmessage=({stage,processed,total})=>{
    if(current!==session||!busy)return;
    message(stages[stage]??stages.preparing);
    if(total>0){bar.max=total;bar.value=processed}else bar.removeAttribute('value');
   };
   const result=await invoke('publish_workshop_mod',{key:session.entry.key,progress,
    draft:{title:title.value.trim(),description:description.value.trim(),tags:tags.value.split(','),visibility:visibility.value},
    preview:selected?Array.from(new Uint8Array(await selected.arrayBuffer())):null,changeNote:note.value.trim()});
   setItem(result.itemId);
   agreement.hidden=!result.agreementRequired;
   message(result.agreementRequired?'Примите соглашение Steam Workshop и повторите публикацию.':'Изменения опубликованы в Steam Workshop.');
   if(!result.agreementRequired){session.published=true;file.value='';clearPreview();note.value=''}
   globalThis.gameMods?.refresh();
  }catch(error){
   const saved=await invoke('workshop_project',{key:session.entry.key}).catch(()=>null);
   if(saved){setItem(saved.itemId);session.published=saved.published;globalThis.gameMods?.refresh()}
   message(errorText(error));
  }finally{busy=false;bar.hidden=true;controls()}
 };
})();
