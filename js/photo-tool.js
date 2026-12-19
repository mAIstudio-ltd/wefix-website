"use strict";
// Original WeFix photo tool adapted to fixed same-origin website operations.
const $ = (s, el = document) => el.querySelector(s);
const MAX_MB = 25, OK_TYPES = ["image/jpeg", "image/png", "image/webp"];
let uploadBusy=false;
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
let ME = null, CFG = { costs: {}, early_bird_upscales: 2 }, PHOTOS = new Map(), SEL = null, POLL = 0;
let RESULTS = [], RES_TOTAL = 0;
let pendingJob = null, submitting = false;

function photoError(operation,status,reference) {
  const messages={
    upload:L("errors.upload","We couldn't upload your photo. Check the file and try again."),
    "create-order":L("errors.createOrder","We couldn't confirm your job started. Check Recent jobs before trying again."),
    "cancel-order":L("errors.cancelOrder","We couldn't confirm the cancellation. Refresh Recent jobs to check its status."),
    orders:L("errors.orders","We couldn't refresh your jobs. Your existing jobs may still be running."),
    photos:L("errors.photos","We couldn't load your uploads. Please try again."),
    results:L("errors.results","We couldn't load your fixed photos. Please try again."),
    credits:L("errors.credits","We couldn't refresh your credits. Please try again."),
    report:L("errors.report","We couldn't send your report. Please try again."),
    "delete-photo":L("errors.deletePhoto","We couldn't confirm deletion of your upload. Refresh My photos to check."),
    "delete-result":L("errors.deleteResult","We couldn't confirm deletion of your fixed photo. Refresh My photos to check."),
    "delete-uploads":L("errors.deleteUploads","We couldn't confirm deletion of your uploads. Refresh My photos to check."),
    "delete-photos":L("errors.deletePhotos","We couldn't confirm deletion of your photos. Refresh the page to check.")
  };
  let message=Object.hasOwn(messages,operation)?messages[operation]:L("errors.connect","We couldn't connect to the photo service. Please try again.");
  if(status===401)message=L("errors.signInAgain","Please sign in again.");
  else if(status===429)message=L("errors.wait","Please wait a moment before trying again.");
  else if(status===413&&operation==="upload")message=L("errors.tooLarge","That photo is too large. Choose a photo up to 25 MB.");
  else if(status===402&&operation==="create-order")message=L("errors.noCredits","You don't have enough available credits for this job. Check your credit balance.");
  else if(status===409&&operation==="delete-uploads")message=L("errors.activeJobs","Wait for active jobs or cancel them first.");
  else if(status===404&&operation==="create-order")message=L("errors.notFound","We couldn't find that photo. Choose it again or upload another.");
  const supportReference=status!==401&&typeof reference==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(reference)?reference:null;
  if(supportReference)message+=" "+L("errors.reference","Support reference: {reference}.",{reference:supportReference});
  return Object.assign(new Error(message),{status,operation,supportReference});
}
// Page language (js/i18n.js): text from the "client.tool" section of the
// language file, English when it is unavailable. Number and date formats
// follow the page language; plurals use the language's plural rules.
function L(key,fallback,vars){
  const i18n=typeof wefixI18n!=="undefined"?wefixI18n:null;
  if(i18n)return i18n.t("tool."+key,vars,fallback);
  return vars?fallback.replace(/\{(\w+)\}/g,(m,n)=>Object.prototype.hasOwnProperty.call(vars,n)?String(vars[n]):m):fallback;
}
async function api(operation,input={}) {
  let r;
  try{r=await fetch("/api/wefix/"+operation,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(input)});}
  catch{throw photoError(operation,0);}
  const reference=r.headers.get("X-Request-ID");
  if(r.status===401){showSignin();throw photoError(operation,401);}
  if(!r.ok)throw photoError(operation,r.status,reference);
  try{return await r.json();}catch{throw photoError(operation,503,reference);}
}
const say = (el, text, err) => { el.textContent = text || ""; el.classList.toggle("err", !!err); };
const showFailure=(target,err,operation)=>{
  const matched=err?.operation===operation;
  say(target,err?.status===401?"":matched?err.message:photoError(operation,0).message,err?.status!==401);
  if(matched&&err?.status!==401&&typeof err.supportReference==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(err.supportReference)){
    const link=document.createElement("a");link.href="/help/conversations/new?reference="+err.supportReference;link.textContent=L("contactSupport","Contact support about this problem");target.append(" ",link);
  }
};
const LOCALE = typeof wefixI18n !== "undefined" && wefixI18n.locale !== "en" ? wefixI18n.intl : undefined;
const day = iso => new Date(iso).toLocaleDateString(LOCALE, { day: "numeric", month: "short", year: "numeric" });
const when = iso => new Date(iso).toLocaleString(LOCALE, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const PLURALS = new Intl.PluralRules(LOCALE);
// Counted nouns: client.tool.plural.<noun>.one/other in the language file.
const plural = (n, w) => {
  const one = PLURALS.select(n) === "one";
  return L("plural." + w.replace(/\W+/g, "_") + (one ? ".one" : ".other"), `{count} ${w}${n === 1 ? "" : "s"}`, { count: n });
};
function el(tag, props = {}, ...kids) { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter(k => k != null)); return e; }

// ---------------------------------------------------------------- dialogs
async function openDialog(d) {
  d.returnValue = ""; d.showModal();
  await new Promise(res => d.addEventListener("close", res, { once: true }));
  return d.returnValue;
}
/** Ask before something that can't be undone. typeWord: the person must type it to confirm. */
async function confirmDlg({ title, text, ok, typeWord }) {
  $("#cf-title").textContent = title; $("#cf-text").textContent = text; $("#cf-ok").textContent = ok;
  const f = $("#cf-field"), inp = $("#cf-input"); f.hidden = !typeWord; inp.value = "";
  if (typeWord) {
    $("#cf-label").textContent = L("typeToConfirm","Type {word} to confirm",{word:typeWord}); $("#cf-ok").disabled = true;
    inp.oninput = () => { $("#cf-ok").disabled = inp.value.trim().toUpperCase() !== typeWord; };
  } else $("#cf-ok").disabled = false;
  return (await openDialog($("#confirm"))) === "yes";
}

// ---------------------------------------------------------------- views
const VIEWS = ["fix", "photos", "account"];
// Keep the page language after sign-in and sign-out.
const LANG = typeof wefixI18n !== "undefined" && wefixI18n.locale !== "en" ? "/" + wefixI18n.locale : "";
function route() {
  if (!ME) return;
  const v = (location.hash.match(/^#\/(\w+)/) || [])[1];
  const view = VIEWS.includes(v) ? v : "fix";
  VIEWS.forEach(n => { $("#v-" + n).hidden = n !== view; });
  document.querySelectorAll("#tabs a").forEach(a => { if (a.dataset.view === view) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
  document.title = { fix: L("title.fix","Fix a photo"), photos: L("title.photos","My photos"), account: L("title.account","Account") }[view] + " | WeFix";
  if (view === "photos") loadResults(true).catch(err=>showFailure($("#photos-msg"),err,"results"));
  if (view === "account") loadAccount().catch(err=>showFailure($("#credits-msg"),err,"credits"));
  $("#h-" + view).focus({ preventScroll: true });
}
VIEWS.forEach(n => $("#h-" + n).setAttribute("tabindex", "-1"));
addEventListener("hashchange", route);

// ---------------------------------------------------------------- sign in
function showSignin() {
  $("#v-migration").hidden=true; $("#migration-code").value=""; $("#migration-form").hidden=true;
  ME = null; clearTimeout(POLL); PHOTOS.clear(); RESULTS=[]; SEL=null; pendingJob=null;
  for(const li of CARDS.values())li.remove(); CARDS.clear();
  for(const id of ["up-msg","go-msg","jobs-msg","photos-msg","credits-msg","data-msg","vw-msg"])say($("#"+id),"");
  VIEWS.forEach(n => { $("#v-" + n).hidden = true; });
  $("#tabs").hidden = true; $("#who").hidden = true; $("#v-signin").hidden = false;
}
$("#email-signin-form").addEventListener("submit",async e=>{
  e.preventDefault();
  const button=$("#email-signin-send");if(button.disabled)return;button.disabled=true;
  try{
    const r=await fetch("/api/email-signin/start",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json","X-WeFix-Locale":typeof wefixI18n!=="undefined"?wefixI18n.locale:"en"},body:JSON.stringify({email:$("#email-signin-address").value.trim()})});
    if(!r.ok)throw Error();
    say($("#email-signin-msg"),L("emailSent","Check your email for a sign-in link."));
  }catch{say($("#email-signin-msg"),L("emailFailed","Unable to send a link. Please try again later."),true);}
  finally{button.disabled=false;}
});
$("#photo-signin").addEventListener("click",async()=>{
  const button=$("#photo-signin");button.disabled=true;
  try{
    const r=await fetch("/api/auth/sign-in/social",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({provider:"google",callbackURL:LANG+"/app",errorCallbackURL:LANG+"/app"})});
    if(!r.ok)throw Error();
    const target=new URL((await r.json()).url);
    if(target.origin!=="https://accounts.google.com")throw Error();
    location.assign(target.href);
  }catch{say($("#si-msg"),L("signInUnavailable","Sign-in is unavailable. Please try again."),true);button.disabled=false;}
});
$("#signout").addEventListener("click",async()=>{
  try{
    const r=await fetch("/api/auth/sign-out",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:"{}"});
    if(!r.ok)throw Error();
    location.assign(LANG+"/app");
  }catch{say($("#data-msg"),L("signOutFailed","Unable to sign out. Please try again."),true);}
});
function showMigration(){
  showSignin();
  $("#v-signin").hidden=true;
  $("#v-migration").hidden=false;
}
async function migration(action,input){
  const r=await fetch("/api/account/migration/"+action,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(input)});
  if(r.status===401){showSignin();throw Error(L("errors.signInAgain","Please sign in again."));}
  if(!r.ok)throw Error(r.status===429?L("migration.tooMany","Too many attempts. Please try again later."):L("migration.failed","Unable to verify your account. Check the code or try again later."));
  return r.json();
}
$("#migration-start").addEventListener("click",async()=>{
  const b=$("#migration-start");b.disabled=true;
  try{
    await migration("start",{});
    $("#migration-form").hidden=false;
    say($("#migration-msg"),L("migration.sent","If an eligible account exists, we have sent a code. Check your email."));
    $("#migration-code").focus();
  }catch(err){say($("#migration-msg"),err.message,true);}
  finally{b.disabled=false;}
});
$("#migration-form").addEventListener("submit",async e=>{
  e.preventDefault();
  const b=$("#migration-confirm"),field=$("#migration-code");
  if(b.disabled)return;
  b.disabled=true;
  try{
    await migration("confirm",{code:field.value.trim()});
    field.value="";
    location.reload();
  }catch(err){field.value="";say($("#migration-msg"),err.message,true);}
  finally{b.disabled=false;}
});
$("#migration-signout").addEventListener("click",async()=>{
  try{
    const r=await fetch("/api/auth/sign-out",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:"{}"});
    if(!r.ok)throw Error();
    location.assign(LANG+"/app");
  }catch{say($("#migration-msg"),L("signOutFailed","Unable to sign out. Please try again."),true);}
});
function setCredits(n) {
  if (typeof n !== "number") return;
  ME.credits = n; $("#credits").textContent = n; $("#a-credits").textContent = n;
  $("#who").setAttribute("aria-label", L("openAccount","{credits}, open your account",{credits:plural(n, "credit")}));
}

// ---------------------------------------------------------------- fix: choosing a photo
function select(id, url) {
  SEL = { id, url };
  const img = $("#pick-img");
  if (url) { img.src = url; img.alt = L("chosen","The chosen photo"); img.hidden = false; $("#pick-empty").hidden = true; }
  document.querySelectorAll("#recent button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.id === id)));
  updateGo();
}
function renderRecent() {
  const row = $("#recent"); row.textContent = "";
  [...PHOTOS.values()].slice(0, 12).forEach(p => {
    const b = el("button", { type: "button" }, el("img", { src: p.thumb, alt: "" }));
    b.dataset.id = p.id; b.setAttribute("aria-label", L("useUpload","Use the photo uploaded {when}",{when:when(p.created)}));
    b.setAttribute("aria-pressed", String(!!SEL && p.id === SEL.id));
    b.addEventListener("click", () => select(p.id, p.url)); row.append(b);
  });
  $("#recent-wrap").hidden = PHOTOS.size === 0;
  renderUploads();
}
async function loadPhotos() {
  const r = await api("photos");
  PHOTOS = new Map(r.items.map(p => [p.id, p])); renderRecent();
}
async function upload(file) {
  const msg = $("#up-msg");
  if (!file || uploadBusy) return;
  if (!OK_TYPES.includes(file.type)) { say(msg, L("badType","Use a JPEG, PNG or WebP photo."), true); return; }
  if (file.size > MAX_MB * 1048576) { say(msg, L("overSize","That photo is over {mb} MB.",{mb:MAX_MB}), true); return; }
  uploadBusy=true;
  const preview=URL.createObjectURL(file);
  const img = $("#pick-img"); img.src = preview; img.alt = L("chosen","The chosen photo"); img.hidden = false; $("#pick-empty").hidden = true;
  SEL = null; updateGo(); say(msg, L("uploading","Uploading…"));
  try {
    $("#c-text").textContent=L("consentText","I own or have permission to edit this photo and consent to processing under the WeFix privacy policy.");
    if((await openDialog($("#consent")))!=="yes"){say(msg,L("notUploaded","Not uploaded."));return;}
    const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(",")[1]);reader.onerror=reject;reader.readAsDataURL(file);});
    const p=await api("upload",{data,consent:true});
    PHOTOS = new Map([[p.id, p], ...PHOTOS]); renderRecent(); select(p.id, p.url);
    say(msg, p.small ? L("uploadedSmall","Uploaded. This photo is small, so upscaling will help most.") : L("uploaded","Uploaded."));
  } catch (err) { showFailure(msg,err,"upload"); }
  finally { uploadBusy=false; if(img.src===preview){img.removeAttribute("src");img.hidden=true;$("#pick-empty").hidden=false;} URL.revokeObjectURL(preview); }
}
$("#file").addEventListener("change", e => { upload(e.target.files[0]); e.target.value = ""; });
const drop = $("#drop");
["dragenter", "dragover"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", e => upload(e.dataTransfer.files[0]));

// ---------------------------------------------------------------- fix: choosing the job
const form = $("#job");
const mode = () => form.elements.mode.value;
function updateGo() {
  const m = mode(), cost = CFG.costs[m];
  $("#o-size").hidden = m === "restore"; $("#o-repair").hidden = m === "upscale";
  $("#o-cz").hidden = !form.elements.colorize.checked;
  const custom = form.elements.target.value === "custom";
  $("#o-dims").hidden = !custom;
  $("#o-size-note").textContent = custom ? L("customSize","Enter a width, a height or both (64 to 8192 pixels). The photo keeps its shape and fits inside them. The photo is made to that size, larger or smaller.")
    : L("fourK","4K makes the long side 3840 pixels. It never makes a photo smaller.");
  $("#go").textContent = cost != null ? L("fixCost","Fix this photo ({credits})",{credits:plural(cost, "credit")}) : L("fix","Fix this photo");
  $("#go").disabled = !SEL || submitting || cost == null;
}
form.addEventListener("change", updateGo);
form.addEventListener("submit", async e => {
  e.preventDefault();
  if(submitting)return;
  const msg = $("#go-msg");
  if (!SEL) { say(msg, L("chooseFirst","Choose a photo first."), true); return; }
  const custom = mode() !== "restore" && form.elements.target.value === "custom";
  if (custom && !form.elements.width.value && !form.elements.height.value) { say(msg, L("enterSize","Enter a width, a height or both."), true); return; }
  const col = form.elements.colorize.checked;
  submitting=true; updateGo(); say(msg, L("starting","Starting…"));
  try {
    const input={photo:SEL.id,mode:mode(),target:form.elements.target.value,
      width:custom?form.elements.width.value:undefined,height:custom?form.elements.height.value:undefined,
      deblur:mode()!=="upscale"&&form.elements.deblur.checked,colorize:col,
      color_style:col?form.elements.color_style.value:undefined,era:col?form.elements.era.value:undefined,
      note:col?form.elements.note.value.trim():undefined};
    const fingerprint=JSON.stringify(input);
    if(!pendingJob||pendingJob.fingerprint!==fingerprint)pendingJob={fingerprint,id:crypto.randomUUID()};
    await api("create-order",{...input,request_id:pendingJob.id});
    pendingJob=null;
    say(msg, L("started","Started. You can leave this page; the photo keeps being made."));
    await loadOrders().catch(err=>showFailure($("#jobs-msg"),err,"orders")); $("#h-jobs").scrollIntoView({ behavior: REDUCED ? "auto" : "smooth" });
  } catch (err) { showFailure(msg,err,"create-order"); } finally { submitting=false; updateGo(); }
});

// ---------------------------------------------------------------- compare slider
function compare(beforeUrl, after) {
  const c = el("div", { className: "compare" });
  c.append(el("img", { src: after.url, alt: L("fixedPhoto","The fixed photo"), width: after.width || 0, height: after.height || 0 }));
  if (beforeUrl) {
    const s = el("input", { type: "range", min: 0, max: 100, value: 50 });
    s.setAttribute("aria-label", L("compare","Compare the original with the fixed photo"));
    s.addEventListener("input", () => c.style.setProperty("--pos", s.value + "%"));
    c.append(el("img", { className: "before", src: beforeUrl, alt: "" }), el("div", { className: "handle" }),
             el("span", { className: "tag l", textContent: L("original","Original") }), el("span", { className: "tag r", textContent: "WeFix" }), s);
  }
  return c;
}
const TARGET = { "4k": "4K", "2x": "2×", "4x": "4×", custom: L("customSizeLabel","custom size") };
const LABEL = { upscale: L("upscale","Upscale"), restore: L("restore","Restore"), both: L("both","Restore and upscale") };
function describe(f, label) {
  f = f || {}; const bits = [label || LABEL[f.mode] || L("fixed","Fixed")];
  if (f.mode !== "restore" && f.target === "custom") bits.push(`${f.width || "auto"} × ${f.height || "auto"} px`);
  else if (f.mode !== "restore" && f.target) bits.push(TARGET[f.target] || f.target);
  if (f.deblur) bits.push(L("deblur","deblur")); if (f.colorize) bits.push(L("colourised","colourised") + (f.color_style && f.color_style !== "natural" ? ` (${L("style." + f.color_style, f.color_style)})` : "") + (f.era ? `, ${f.era}` : ""));
  return bits.join(", ");
}

// ---------------------------------------------------------------- fix: recent jobs
const CARDS = new Map();
function stateText(o) {
  if (o.status === "queued") return o.ahead ? L("ahead","Waiting, {count} ahead of you",{count:o.ahead}) : L("waiting","Waiting to start");
  if (o.status === "running") return `${o.stage_text || L("working","Working")}${o.left_s ? L("minutesLeft",", about {minutes} min left",{minutes:Math.max(1, Math.round(o.left_s / 60))}) : ""}`;
  if (o.status === "done") return L("done","Done");
  if (o.status === "failed") return L("failed","We couldn't fix this photo. Check your credit history for returned credits.");
  return L("cancelled","Cancelled");
}
function card(o) {
  const li = el("li", { className: "job " + o.status }); li.dataset.status = o.status;
  li.append(el("div", { className: "job-head" }, el("h3", { textContent: describe(o.form, o.label) }), el("span", { className: "state small", textContent: stateText(o) })));
  if (o.status === "queued" || o.status === "running") {
    const bar = el("div", { className: "bar" }, el("i"));
    bar.setAttribute("role", "progressbar"); bar.setAttribute("aria-label", L("progress","Progress")); bar.setAttribute("aria-valuemin", "0"); bar.setAttribute("aria-valuemax", "100");
    const x = el("button", { type: "button", className: "btn ghost", textContent: L("cancel","Cancel") });
    x.addEventListener("click", async () => { x.disabled = true; say($("#jobs-msg"),""); try { await api("cancel-order",{id:o.id}); await loadOrders().catch(err=>showFailure($("#jobs-msg"),err,"orders")); } catch (err) { showFailure($("#jobs-msg"),err,"cancel-order"); } finally { x.disabled=false; } });
    li.append(bar, el("div", { className: "row" }, x));
  }
  const out = (o.assets || []).find(a => a.kind === "photo");
  if (o.status === "done" && out) {
    const src = PHOTOS.get((o.form || {}).photo);
    li.append(compare(src && src.url, out));
    const dl = el("a", { className: "btn", href: out.url, textContent: L("download","Download") }); dl.download = (out.name || "wefix.png").replace(/^maistudio-/, "wefix-");
    const row = el("div", { className: "row" }, dl);
    if (out.width && out.height) row.append(el("span", { className: "small", textContent: L("pixels","{width} × {height} pixels",{width:out.width,height:out.height}), style: "align-self:center" }));
    li.append(row);
  }
  return li;
}
function progress(li, o) {
  const i = li.querySelector(".bar i"), pct = Math.round((o.frac || 0) * 100);
  if (i) { i.style.width = Math.max(3, pct) + "%"; i.parentElement.setAttribute("aria-valuenow", String(pct)); }
  li.querySelector(".state").textContent = stateText(o);
}
async function loadOrders() {
  clearTimeout(POLL);
  let r;
  try{r=await api("orders");}catch(err){
    if(err.status!==401&&ME&&[...CARDS.values()].some(li=>["queued","running"].includes(li.dataset.status)))POLL=setTimeout(()=>loadOrders().catch(e=>showFailure($("#jobs-msg"),e,"orders")),10000);
    throw err;
  }
  say($("#jobs-msg"),"");
  setCredits(r.credits);
  const list = r.items.filter(o => o.kind === "upscale").slice(0, 8), ol = $("#jobs"), seen = new Set();
  list.forEach((o, idx) => {
    seen.add(o.id);
    let li = CARDS.get(o.id);
    if (!li || li.dataset.status !== o.status) { const n = card(o); if (li) li.replaceWith(n); li = n; CARDS.set(o.id, li); }
    progress(li, o);
    if (ol.children[idx] !== li) ol.insertBefore(li, ol.children[idx] || null);
  });
  for (const [id, li] of CARDS) if (!seen.has(id)) { li.remove(); CARDS.delete(id); }
  $("#jobs-empty").hidden = list.length > 0;
  if (list.some(o => o.status === "queued" || o.status === "running")) POLL = setTimeout(() => loadOrders().catch(err=>showFailure($("#jobs-msg"),err,"orders")), 3000);
}

// ---------------------------------------------------------------- my photos
async function loadResults(reset) {
  const r = await api("results",{offset:reset?0:RESULTS.length,limit:24});
  say($("#photos-msg"),"");
  RESULTS = reset ? r.items : RESULTS.concat(r.items); RES_TOTAL = r.total;
  const g = $("#gallery"); g.textContent = "";
  RESULTS.forEach(a => {
    const open = el("button", { type: "button", className: "open" }, el("img", { src: a.thumb, alt: "", loading: "lazy" }));
    open.setAttribute("aria-label", L("openResult","Open {what}, {date}",{what:describe(a.form),date:day(a.created)}));
    open.addEventListener("click", () => view(a));
    g.append(el("li", { className: "tile" }, open, el("div", { className: "cap", textContent: `${describe(a.form)} · ${day(a.created)}` })));
  });
  $("#res-count").textContent = RES_TOTAL ? plural(RES_TOTAL, "photo") : "";
  $("#res-empty").hidden = RES_TOTAL > 0;
  $("#res-more").hidden = RESULTS.length >= RES_TOTAL;
}
$("#res-more").addEventListener("click", () => loadResults(false).catch(err=>showFailure($("#photos-msg"),err,"results")));

function renderUploads() {
  const g = $("#uploads"); g.textContent = "";
  [...PHOTOS.values()].forEach(p => {
    const use = el("button", { type: "button", className: "open" }, el("img", { src: p.thumb, alt: "", loading: "lazy" }));
    use.setAttribute("aria-label", L("fixUpload","Fix the photo uploaded {when}",{when:when(p.created)}));
    use.addEventListener("click", () => { select(p.id, p.url); location.hash = "#/fix"; });
    const x = el("button", { type: "button", className: "x", textContent: "×" });
    x.setAttribute("aria-label", L("deleteUploadFrom","Delete the upload from {when}",{when:when(p.created)}));
    x.addEventListener("click", async () => {
      if (!await confirmDlg({ title: L("deleteUpload.title","Delete this upload?"), text: L("deleteUpload.text","Photos already made from it are kept."), ok: L("delete","Delete") })) return;
      try { await api("delete-photo",{id:p.id}); PHOTOS.delete(p.id); if (SEL && SEL.id === p.id) { SEL = null; updateGo(); } renderRecent(); }
      catch (err) { showFailure($("#photos-msg"),err,"delete-photo"); }
    });
    g.append(el("li", { className: "tile" }, use, x));
  });
  $("#ups-empty").hidden = PHOTOS.size > 0; $("#ups-clear").hidden = PHOTOS.size === 0;
}
$("#ups-clear").addEventListener("click", async () => {
  const button=$("#ups-clear");
  if(button.disabled)return;
  button.disabled=true;
  try {
    if(!await confirmDlg({title:L("deleteUploads.title","Delete all uploads?"),text:L("deleteUploads.text","This deletes your original uploads. Fixed photos are kept."),ok:L("deleteUploads.ok","Delete all")}))return;
    await api("delete-uploads");
    PHOTOS.clear(); SEL=null;
    $("#pick-img").removeAttribute("src"); $("#pick-img").hidden=true; $("#pick-empty").hidden=false;
    updateGo(); renderRecent();
  } catch(err) {
    showFailure($("#photos-msg"),err,"delete-uploads");
  } finally {button.disabled=false;}
});
let VIEWING = null;
function view(a) {
  VIEWING = a;
  const src = PHOTOS.get((a.form || {}).photo);
  $("#vw-title").textContent = describe(a.form);
  const body = $("#vw-body"); body.textContent = ""; body.append(compare(src && src.url, a));
  $("#vw-meta").textContent = [a.width && a.height ? L("pixels","{width} × {height} pixels",{width:a.width,height:a.height}) : "", when(a.created), src ? "" : L("originalDeleted","The original upload was deleted.")].filter(Boolean).join(" · ");
  const dl = $("#vw-dl"); dl.href = a.url; dl.download = a.name || "wefix.png";
  say($("#vw-msg"), ""); $("#viewer").showModal();
}
$("#vw-close").addEventListener("click", () => $("#viewer").close());
$("#vw-again").addEventListener("click", () => { select(VIEWING.id, VIEWING.url); $("#viewer").close(); location.hash = "#/fix"; });
$("#vw-report").addEventListener("click", async () => {
  const note = prompt(L("reportPrompt","What's wrong with this photo? (optional)"));
  if (note === null) return;
  try { await api("report",{id:VIEWING.id,note:note.trim()||"Customer reported a problem"}); say($("#vw-msg"), L("reportThanks","Thanks. We'll look at it.")); }
  catch (err) { showFailure($("#vw-msg"),err,"report"); }
});
$("#vw-del").addEventListener("click", async () => {
  $("#viewer").close();
  if (!await confirmDlg({ title: L("deleteResult.title","Delete this photo?"), text: L("deleteResult.text","It's deleted for good. Download it first if you want to keep it."), ok: L("delete","Delete") })) { $("#viewer").showModal(); return; }
  try { await api("delete-result",{id:VIEWING.id}); await loadResults(true).catch(err=>showFailure($("#photos-msg"),err,"results")); } catch (err) { showFailure($("#photos-msg"),err,"delete-result"); }
});

// ---------------------------------------------------------------- account
const WHAT = { "welcome wefix": L("history.welcome","Welcome credits"), "wefix early bird": L("history.earlyBirdUpscales","Early-bird upscales"), welcome: L("history.welcome","Welcome credits") };
function whatFor(i) {
  if(i.early_bird)return L("history.earlyBird","Early-bird credits");
  return { grant: L("history.grant","Credits added"), order: L("history.order","Photo fixed"), refund: L("history.refund","Returned after a failed job"), adjust: L("history.adjust","Adjusted"), purchase:L("history.purchase","Purchased credits"), purchase_reversal:L("history.reversal","Purchase reversed") }[i.reason] || i.reason;
}
async function loadAccount() {
  $("#a-email").textContent = ME.email;
  const c = CFG.costs;
  $("#a-prices").textContent = c.upscale != null ? L("prices","Prices: Upscale {upscale}, Restore {restore}, Restore and upscale {both}.",{upscale:plural(c.upscale, "credit"),restore:plural(c.restore, "credit"),both:plural(c.both, "credit")}) : "";
  const r = await api("credits");
  say($("#credits-msg"),"");
  setCredits(r.balance);
  const tb = $("#hist tbody"); tb.textContent = "";
  r.items.forEach(i => tb.append(el("tr", {}, el("td", { textContent: day(i.when) }), el("td", { textContent: whatFor(i) }),
    el("td", { className: "num" + (i.delta > 0 ? " plus" : ""), textContent: (i.delta > 0 ? "+" : "") + i.delta }))));
  $("#hist").hidden = r.items.length === 0; $("#hist-empty").hidden = r.items.length > 0;
  return r;
}
$("#del-photos").addEventListener("click", async () => {
  if (!await confirmDlg({ title: L("deleteAll.title","Delete all your WeFix photos?"), text: L("deleteAll.text","Every upload and fixed photo is deleted for good. Your account and credits stay."), ok: L("deleteAll.ok","Delete all photos"), typeWord: L("deleteAll.word","DELETE") })) return;
  try {
    const r = await api("delete-photos");
    PHOTOS.clear(); SEL = null; updateGo(); renderRecent(); RESULTS = [];
    say($("#data-msg"), L("deleted","Deleted {results} and {uploads}.",{results:plural(r.results, "fixed photo"),uploads:plural(r.uploads, "upload")}));
  } catch (err) { showFailure($("#data-msg"),err,"delete-photos"); }
});
// ---------------------------------------------------------------- start
(async function start() {
  try {
    let me;
    try{me=await api("profile");}catch(err){if(err.status===403){showMigration();return;}throw err;}
    if (!me || me.signed_in === false) { showSignin(); return; }
    CFG = await api("config");
    ME = me; setCredits(me.credits);
    $("#v-signin").hidden = true; $("#tabs").hidden = false; $("#who").hidden = false;
    updateGo(); route();
    await loadPhotos().catch(err=>showFailure($("#up-msg"),err,"photos"));
    if(!ME)return;
    await loadOrders().catch(err=>showFailure($("#jobs-msg"),err,"orders"));
    if(!ME)return;
    const hist = await api("credits");
    const eb = hist.items.find(i => i.early_bird===true && Date.now() - new Date(i.when) < 14 * 864e5);
    if (eb) { const b = $("#eb-banner"); b.textContent = L("earlyBird","Your early-bird credits are in: {credits}, enough for {upscales}.",{credits:plural(eb.delta, "credit"),upscales:plural(CFG.early_bird_upscales, "4K upscale")}); b.hidden = false; }
  } catch (err) { if(err.status!==401){if(ME)showFailure($("#credits-msg"),err,"credits");else{showSignin();say($("#si-msg"),err?.operation?err.message:photoError("profile",0).message,true);}} }
})();
