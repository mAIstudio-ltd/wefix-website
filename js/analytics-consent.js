// FIX-55: basic consent mode. No Google code until a valid persisted opt-in.
// The first-party preference is versioned, host-only and contains no identity.
import {createAnalytics,drainOutbox,clearOutbox,takeSignIn,forgetSignIn} from "./analytics.js";
import {bindLandingAnalytics,bindAppAnalytics} from "./landing-analytics.js";
export const preferenceName="__Host-wefix_analytics_v1";
export const preferenceSeconds=180*24*60*60;
export function readPreference(header="") {
  const matches=String(header).split(";").map(v=>v.trim()).filter(v=>v.startsWith(preferenceName+"="));
  if(matches.length!==1)return "";
  const value=matches[0].slice(preferenceName.length+1);
  return ["accepted","rejected"].includes(value)?value:"";
}
export function preferenceCookie(choice) {
  if(!["accepted","rejected"].includes(choice))throw new Error("Invalid consent choice");
  return preferenceName+"="+choice+"; Path=/; Max-Age="+preferenceSeconds+"; Secure; SameSite=Lax";
}
// The original marketing navigation uses these exact public section anchors.
const publicAnchors=new Set(["","#main","#top","#what","#examples","#how","#pricing","#waitlist","#faq"]);
export function browserPreference(doc) {
  try{return readPreference(doc.cookie);}catch{return "";}
}
function writeCookie(doc,value) {
  try{doc.cookie=value;return true;}catch{return false;}
}
// Public Help Centre pages may also load tags; private routes never do.
const helpPage=/^\/help\/(?:categories|articles)\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
const hosts=new Set(["wefix.pics","uat.wefix.pics"]);
export const trackedHost=value=>hosts.has(value)?value:"wefix.pics";
// Signed-in pages that may load tags. Payment pages (/billing/checkout and
// /billing/return), support tickets and account deletion never do.
const appViews=new Map([["","/app"],["#/fix","/app"],["#/photos","/app/photos"],["#/account","/app/account"],
  ["#/account/settings","/app/account/settings"],["#/account/cards","/app/account/cards"]]);
// The sign-in page may carry only where to go next and a fixed error flag;
// never a support reference or anything else.
export function signInQuery(search) {
  if(!search)return true;
  const params=new URLSearchParams(search);
  for(const [key,value] of params){
    if(key==="next"&&["app","billing","tickets"].includes(value)&&params.getAll("next").length===1)continue;
    if(key==="error"&&["1","account_not_linked"].includes(value)&&params.getAll("error").length<=2)continue;
    return false;
  }
  return "?"+params.toString()===search;
}
const barePath=pathname=>pathname.replace(/^\/[a-z]{2}(?=\/)/,"");
export function cleanLanding(location,host="wefix.pics") {
  if(location.protocol!=="https:"||location.hostname!==trackedHost(host)||
    !["","443"].includes(location.port))return false;
  // Translated pages live under a language prefix such as /es/; the same
  // public pages are tracked in every language.
  const pathname=barePath(location.pathname);
  if(pathname==="/sign-in")return signInQuery(location.search)&&location.hash==="";
  if(location.search)return false;
  if(pathname==="/app")return appViews.has(location.hash);
  if(pathname==="/billing/history")return ["","#main"].includes(location.hash);
  if(["/","/index.html"].includes(pathname))return publicAnchors.has(location.hash);
  return (pathname==="/help"||helpPage.test(pathname))&&["","#main"].includes(location.hash);
}
// Report the canonical page address only: never the query, fragment or referrer.
// Views inside the photo tool are reported as virtual paths such as /app/photos.
export function pageLocation(location,host="wefix.pics") {
  const pathname=location.pathname==="/index.html"?"/":location.pathname;
  const prefix=pathname.slice(0,pathname.length-barePath(pathname).length);
  const app=barePath(pathname)==="/app"&&appViews.get(location.hash);
  return "https://"+trackedHost(host)+(app?prefix+app:pathname);
}
export function siteLanguage(location) {
  return /^\/([a-z]{2})\//.exec(location.pathname)?.[1]||"en";
}
export function consentState(accepted) {
  return {analytics_storage:accepted?"granted":"denied",ad_storage:"denied",ad_user_data:"denied",ad_personalization:"denied"};
}
export function startContainer({win,doc,id,load,host="wefix.pics"}) {
  if(!load||!/^GTM-[A-Z0-9]{4,20}$/.test(id)||!cleanLanding(win.location,host)||
      browserPreference(doc)!=="accepted"||doc.getElementById("wefix-gtm"))return false;
  win.dataLayer=win.dataLayer||[];
  function gtag(){win.dataLayer.push(arguments);}
  gtag("consent","default",consentState(false));
  // The cookie was read as "accepted" just above, so grant analytics_storage
  // before GTM starts. Ad signals stay denied. Tags in GTM must still be set
  // to require analytics_storage so they never fire without this grant.
  gtag("consent","update",consentState(true));
  win.dataLayer.push({"gtm.start":Date.now(),event:"gtm.js"});
  // Configure GTM to use these explicit values, not the browser URL/referrer.
  win.dataLayer.push({event:"wefix_page_view",page_location:pageLocation(win.location,host),page_referrer:"",site_language:siteLanguage(win.location)});
  const script=doc.createElement("script");
  script.id="wefix-gtm";script.async=true;script.referrerPolicy="no-referrer";
  script.src="https://www.googletagmanager.com/gtm.js?id="+id;
  doc.head.append(script);
  return true;
}
export function clearAnalyticsCookies(doc) {
  let cookie;
  try{cookie=doc.cookie;}catch{return false;}
  let cleared=true;
  for(const entry of cookie.split(";")){
    const key=entry.trim().split("=")[0];
    if(!/^_ga(?:_[A-Za-z0-9]+)?$/.test(key))continue;
    const host=writeCookie(doc,key+"=; Max-Age=0; Path=/; Secure; SameSite=Lax");
    const domain=writeCookie(doc,key+"=; Max-Age=0; Path=/; Domain=wefix.pics; Secure; SameSite=Lax");
    cleared=cleared&&host&&domain;
  }
  return cleared;
}
// After a sign-in started on a tracked page, ask the server whether this
// browser session is new and whether it created the account. The answer has
// no identifiers; the method comes from the button the customer pressed.
export async function reportSignIn(win,storage,analytics) {
  const method=takeSignIn(storage);
  if(!method)return false;
  try{
    const response=await win.fetch("/api/analytics/session-start",{credentials:"same-origin",headers:{accept:"application/json"}});
    if(response.status===401)return false; // Not signed in yet: keep it for the next page.
    forgetSignIn(storage);
    if(!response.ok)return false;
    const {kind}=await response.json();
    return ["sign_up","login"].includes(kind)?analytics.track(kind,{method}):false;
  }catch{forgetSignIn(storage);return false;}
}
export function init(win,doc) {
  const panel=doc.getElementById("analytics-consent");
  if(!panel)return;
  const settings=[...doc.querySelectorAll("[data-cookie-settings]")];
  const status=panel.querySelector("[data-consent-status]");
  // While the banner is open, keep focused and scrolled-to content clear of it.
  const clearance=()=>{doc.documentElement.style.scrollPaddingBottom=panel.hidden?"":(panel.offsetHeight+16)+"px";};
  const show=visible=>{panel.hidden=!visible;for(const b of settings)b.setAttribute("aria-expanded",String(visible));clearance();};
  const initial=browserPreference(doc);
  show(!initial);
  const host=trackedHost(panel.dataset.host);
  let active=startContainer({win,doc,id:panel.dataset.container,load:panel.dataset.load==="yes",host});
  let withdrawalUnpersisted=false;
  const analytics=createAnalytics({target:win,hasConsent:()=>browserPreference(doc)==="accepted",isActive:()=>active&&!withdrawalUnpersisted&&cleanLanding(win.location,host)});
  win.wefixAnalytics=analytics;
  let storage=null;
  try{storage=win.sessionStorage;}catch{}
  bindLandingAnalytics(doc,analytics,{storage,location:win.location});
  bindAppAnalytics(doc,analytics);
  if(active&&storage){
    // Send what the checkout page recorded, then any finished sign-in.
    drainOutbox(storage,analytics);
    reportSignIn(win,storage,analytics);
  }
  // Views inside the photo tool change only the fragment: report each one.
  let lastLocation=active?pageLocation(win.location,host):"";
  win.addEventListener("hashchange",()=>{
    if(!active||withdrawalUnpersisted||!cleanLanding(win.location,host))return;
    const location=pageLocation(win.location,host);
    if(location===lastLocation)return;
    lastLocation=location;
    try{win.dataLayer.push({event:"wefix_page_view",page_location:location,page_referrer:"",site_language:siteLanguage(win.location)});}catch{}
  });
  for(const b of settings)b.addEventListener("click",()=>{
    const opening=panel.hidden;show(opening);
    if(opening)panel.querySelector("[data-choice]")?.focus();
  });
  doc.addEventListener("keydown",event=>{
    if(event.key==="Escape"&&!panel.hidden&&browserPreference(doc)){show(false);settings[0]?.focus();}
  });
  const stop=()=>{
    if(active){
      active=false;
      // Stop application events before signalling the third-party runtime.
      // A third-party exception must not prevent preference persistence.
      try{
        function gtag(){win.dataLayer.push(arguments);}
        gtag("consent","update",consentState(false));
        win.dataLayer.push({event:"wefix_consent_withdrawn"});
      }catch{}
    }
    clearAnalyticsCookies(doc);
    try{clearOutbox(win.sessionStorage);}catch{}
  };
  // Page language strings (js/i18n.js); English when unavailable.
  const say=(key,fallback)=>win.wefixI18n?win.wefixI18n.t(key,undefined,fallback):fallback;
  const failedWithdrawal=()=>{
    withdrawalUnpersisted=true;
    stop();
    show(true);
    status.textContent=say("consent.stuck","Analytics is stopped in this tab, but your browser still reports an accepted preference. Please allow cookie changes and reject analytics again.");
  };
  const reconcile=()=>{
    const choice=browserPreference(doc);
    if(active&&!cleanLanding(win.location,host)){
      // A same-document URL change does not unload an existing tag runtime.
      // Remove it by navigating under the normal request/loader guards.
      stop();
      win.location.reload();
      return;
    }
    if(withdrawalUnpersisted&&choice==="accepted")return;
    if(choice!==initial){
      if(choice!=="accepted")stop();
      win.location.reload();
    }
  };
  // Explicit withdrawal is propagated even if saving/deleting the cookie
  // failed. Do not reload another tab into a stale accepted preference.
  let channel;
  try{
    channel=new win.BroadcastChannel("wefix-analytics-v1");
    channel.onmessage=event=>{
      if(event.data==="withdrawn"&&browserPreference(doc)==="accepted"){
        failedWithdrawal();
        return;
      }
      if(event.data==="withdrawn"||event.data==="changed")reconcile();
    };
  }catch{}
  win.addEventListener("focus",reconcile);
  doc.addEventListener("visibilitychange",()=>{if(!doc.hidden)reconcile();});
  win.addEventListener("pageshow",reconcile);
  win.addEventListener("hashchange",reconcile);
  win.addEventListener("popstate",reconcile);
  if(active)win.setInterval(reconcile,5000);
  for(const button of panel.querySelectorAll("[data-choice]")){
    button.addEventListener("click",()=>{
      const choice=button.dataset.choice;
      if(choice!=="accepted"&&choice!=="rejected")return;
      if(choice==="rejected")stop();
      const written=writeCookie(doc,preferenceCookie(choice));
      if(choice==="rejected"&&browserPreference(doc)!=="rejected"){
        writeCookie(doc,preferenceName+"=; Path=/; Max-Age=0; Secure; SameSite=Lax");
      }
      const saved=browserPreference(doc);
      if(choice==="rejected")channel?.postMessage("withdrawn");
      if(!written||saved!==choice){
        if(choice==="rejected"&&saved==="accepted"){
          failedWithdrawal();
          return;
        }
        stop();
        show(true);
        status.textContent=say("consent.saveFailed","Your preference could not be saved. Analytics is stopped on this page. Please check your browser's cookie settings.");
        if(saved!==initial)channel?.postMessage("changed");
        // When deletion succeeded, reload under denied CSP.
        if(choice==="rejected"&&saved!=="accepted"&&initial==="accepted")win.location.reload();
        return;
      }
      withdrawalUnpersisted=false;
      channel?.postMessage("changed");
      if(choice!==initial||(!active&&choice==="accepted"&&cleanLanding(win.location,host)))win.location.reload();
      else show(false);
    });
  }
}
if(typeof window!=="undefined"&&typeof document!=="undefined")init(window,document);
