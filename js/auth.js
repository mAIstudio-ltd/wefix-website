"use strict";
// Page language (js/i18n.js): keep the visitor in their language after sign-in.
const i18n=typeof window!=="undefined"?window.wefixI18n:undefined,lang=i18n&&i18n.locale!=="en"?"/"+i18n.locale:"";
const say=(key,fallback)=>i18n?i18n.t(key,undefined,fallback):fallback;
// Each provider's sign-in page. Any other destination is refused.
const PROVIDER_ORIGINS={google:"https://accounts.google.com",apple:"https://appleid.apple.com",microsoft:"https://login.microsoftonline.com"};
document.addEventListener("click",async event=>{
  const button=event.target.closest("[data-signin-provider],[data-signout]");
  if(!button)return;
  const signout=button.hasAttribute("data-signout");
  const provider=signout?"":button.getAttribute("data-signin-provider");
  if(!signout&&!Object.prototype.hasOwnProperty.call(PROVIDER_ORIGINS,provider))return;
  button.disabled=true;
  const upload=button.hasAttribute("data-app-signin");
  const billing=button.hasAttribute("data-billing-signin"),newTicket=button.hasAttribute("data-new-ticket-signin");
  const raw=button.getAttribute("data-support-reference"),reference=typeof raw==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(raw)?raw:"";
  const callbackURL=lang+(upload?"/app":billing?"/billing/checkout":newTicket?"/help/conversations/new"+(reference?"?reference="+reference:""):"/help/conversations");
  const errorCallbackURL=lang+"/sign-in?next="+(upload?"app":billing?"billing":newTicket?"new-ticket":"tickets")+"&error=1"+(newTicket&&reference?"&reference="+reference:"");
  try{
    const response=await fetch(signout?"/api/auth/sign-out":"/api/auth/sign-in/social",{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify(signout?{}:{provider,callbackURL,errorCallbackURL})});
    if(!response.ok)throw new Error();
    if(signout){location.assign(lang+"/");return;}
    const data=await response.json(),target=new URL(data.url);
    if(target.origin!==PROVIDER_ORIGINS[provider])throw new Error();
    location.assign(target.href);
  }catch{const status=document.getElementById("auth-status");if(status)status.textContent=say("auth.unavailable","Sign-in is unavailable. Please try again.");else alert(say("auth.signOutFailed","Unable to sign out. Please try again."));button.disabled=false;}
});
