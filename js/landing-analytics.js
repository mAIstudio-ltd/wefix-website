// Only loaded by the policy-gated consent module. No collection or storage here
// beyond the fixed events in analytics.js. Never read link URLs, form text,
// file names or other page content beyond the fixed attributes below.
import {rememberSignIn,forgetSignIn} from "./analytics.js";
const trusted=event=>event.isTrusted&&!event.defaultPrevented&&event.button===0;
export function bindLandingAnalytics(doc,analytics,{storage=null,location=null}={}) {
  function onClick(event) {
    if(!trusted(event))return;
    const target=event.target;
    const link=target?.closest?.("a[data-app-link]");
    // Do not inspect or transmit arbitrary link URLs or DOM text.
    if(link){if(link.getAttribute("href")==="/app")analytics.track("photo_tool_open_requested");return;}
    const lang=target?.closest?.("a[data-lang-switch]");
    if(lang){if(!lang.hasAttribute("aria-current"))analytics.track("language_switched",{language:lang.getAttribute("hreflang")});return;}
    const provider=target?.closest?.("[data-signin-provider]");
    if(provider){
      const method=provider.getAttribute("data-signin-provider");
      if(analytics.track("sign_in_started",{method})&&storage)rememberSignIn(storage,method);
    }
  }
  function onWaitlist(event) {
    if(event.target!==doc)return;
    analytics.track("waitlist_joined");
  }
  doc.addEventListener("click",onClick);
  doc.addEventListener("wefix:waitlist-joined",onWaitlist);
  // A sign-in that came back with an error.
  if(location&&/^\/(?:[a-z]{2}\/)?sign-in$/.test(location.pathname)){
    const errors=new URLSearchParams(location.search).getAll("error");
    if(errors.length){
      if(storage)forgetSignIn(storage);
      analytics.track("sign_in_failed",{reason:errors.includes("account_not_linked")?"not_linked":"failed"});
    }
  }
  // The pricing section was actually seen, once per page.
  let observer;
  const pricing=doc.getElementById?.("pricing"),Observer=doc.defaultView?.IntersectionObserver;
  if(pricing&&Observer){
    observer=new Observer(entries=>{
      if(entries.some(e=>e.isIntersecting)&&analytics.track("pricing_viewed"))observer.disconnect();
    },{threshold:0.4});
    observer.observe(pricing);
  }
  return ()=>{
    doc.removeEventListener("click",onClick);
    doc.removeEventListener("wefix:waitlist-joined",onWaitlist);
    observer?.disconnect();
  };
}
// Photo tool and account pages. File details arrive from photo-tool-preview.js
// as a type and byte size only; they are reported as fixed bands.
const fileTypes={"image/jpeg":"jpeg","image/png":"png","image/webp":"webp"};
export const sizeBand=bytes=>bytes<1048576?"under_1mb":bytes<5*1048576?"1_5mb":"5_25mb";
export function bindAppAnalytics(doc,analytics) {
  function onClick(event) {
    if(!trusted(event))return;
    const link=event.target?.closest?.("a[href]");
    if(link&&/^(?:\/[a-z]{2})?\/billing\/checkout$/.test(link.getAttribute("href")))analytics.track("buy_credits_clicked");
  }
  function onSelected(event) {
    const type=fileTypes[event.detail?.type],size=event.detail?.size;
    if(type&&Number.isSafeInteger(size)&&size>0)analytics.track("photo_selected",{file_type:type,size_band:sizeBand(size)});
  }
  function onRejected(event) {
    analytics.track("photo_rejected",{reason:event.detail?.reason});
  }
  function onSubmit(event) {
    const form=event.target;
    if(form?.id!=="job"||!form.elements)return;
    analytics.track("photo_fix_requested",{fix_mode:form.elements.mode?.value,target_size:form.elements.target?.value,colorize:form.elements.colorize?.checked?"yes":"no"});
  }
  doc.addEventListener("click",onClick);
  doc.addEventListener("wefix:photo-selected",onSelected);
  doc.addEventListener("wefix:photo-rejected",onRejected);
  doc.addEventListener("submit",onSubmit,true);
  return ()=>{
    doc.removeEventListener("click",onClick);
    doc.removeEventListener("wefix:photo-selected",onSelected);
    doc.removeEventListener("wefix:photo-rejected",onRejected);
    doc.removeEventListener("submit",onSubmit,true);
  };
}
