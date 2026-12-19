// Local-only interactions for the authenticated page before GPU admission.
import {tr,intlLocale} from "./i18n-strings.js";
export function mountPhotoPreview(doc, win) {
  const $=id=>doc.getElementById(id);
  const form=$("job"),file=$("file"),drop=$("drop"),img=$("pick-img"),msg=$("up-msg");
  let preview=null;
  function clear(){
    if(preview)win.URL.revokeObjectURL(preview);
    preview=null;img.removeAttribute("src");img.hidden=true;$("pick-empty").hidden=false;
  }
  // Only the file type and byte size are shared, for analytics bands.
  const notify=(name,detail)=>{try{doc.dispatchEvent(new win.CustomEvent(name,{detail}));}catch{}};
  function select(photo){
    if(!photo)return;
    if(!["image/jpeg","image/png","image/webp"].includes(photo.type)||!photo.size||photo.size>25*1048576){
      notify("wefix:photo-rejected",{reason:["image/jpeg","image/png","image/webp"].includes(photo.type)?"size":"type"});
      msg.textContent=tr("preview.badFile","Choose a JPEG, PNG or WebP photo up to 25 MB.");return;
    }
    notify("wefix:photo-selected",{type:photo.type,size:photo.size});
    clear();
    preview=win.URL.createObjectURL(photo);
    img.src=preview;img.alt=tr("preview.chosen","The chosen photo");img.hidden=false;$("pick-empty").hidden=true;
    msg.textContent=tr("preview.selected","Photo selected. No file has been uploaded.");
  }
  file.addEventListener("change",()=>{select(file.files[0]);file.value="";});
  for(const name of ["dragenter","dragover"])drop.addEventListener(name,e=>{e.preventDefault();drop.classList.add("over");});
  for(const name of ["dragleave","drop"])drop.addEventListener(name,e=>{e.preventDefault();drop.classList.remove("over");});
  drop.addEventListener("drop",e=>select(e.dataTransfer?.files[0]));
  img.addEventListener("error",()=>{clear();notify("wefix:photo-rejected",{reason:"preview"});msg.textContent=tr("preview.previewFailed","This photo could not be previewed.");});
  function options(){
    const mode=form.elements.mode.value,target=form.elements.target.value;
    $("o-size").hidden=mode==="restore";$("o-repair").hidden=mode==="upscale";
    $("o-cz").hidden=!form.elements.colorize.checked;
    $("o-dims").hidden=target!=="custom";
    $("o-size-note").textContent=target==="custom"?tr("preview.customSize","Enter a width, a height or both (64 to 8192 pixels). The photo keeps its shape and fits inside them."):target==="4k"?tr("preview.fourK","4K makes the long side 3840 pixels. It never makes a photo smaller."):tr("preview.larger","The photo is made larger while keeping its shape.");
    $("go").disabled=true;
  }
  form.addEventListener("change",options);
  form.addEventListener("submit",e=>e.preventDefault());
  function route(){
    const match=/^#\/account(?:\/(settings|cards))?$/.exec(win.location.hash);
    const account=!!match,photos=win.location.hash==="#/photos",section=match?.[1]||"overview";
    $("v-fix").hidden=account||photos;$("v-photos").hidden=!photos;$("preview-account").hidden=!account;
    for(const a of doc.querySelectorAll("[data-app-nav]")){
      if(a.getAttribute("data-app-nav")===(account?"account":photos?"photos":"fix"))a.setAttribute("aria-current","page");
      else a.removeAttribute("aria-current");
    }
    for(const a of doc.querySelectorAll("[data-account-nav]")){
      if(a.getAttribute("data-account-nav")===section)a.setAttribute("aria-current","page");
      else a.removeAttribute("aria-current");
    }
    for(const view of doc.querySelectorAll("[data-account-view]"))view.hidden=view.getAttribute("data-account-view")!==section;
  }
  win.addEventListener("hashchange",route);
  win.addEventListener("pagehide",e=>{if(!e.persisted)clear();});
  options();route();
}
if(typeof document!=="undefined")mountPhotoPreview(document,window);
