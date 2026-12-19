// Browser-only adapter; independently testable without loading Stripe.js.
import {tr,intlLocale} from "./i18n-strings.js";
export const STRIPE_JS_URL="https://js.stripe.com/dahlia/stripe.js";
let pending;
export function loadStripeJs(){
  const existing=document.querySelector('script[src="'+STRIPE_JS_URL+'"]');
  if(window.Stripe)return existing?Promise.resolve(window.Stripe):Promise.reject(Error("Incompatible payment library"));
  if(pending)return pending;
  pending=new Promise((resolve,reject)=>{
    const script=existing||document.createElement("script");
    function cleanup(){clearTimeout(timer);script.removeEventListener("load",loaded);script.removeEventListener("error",failed);}
    function failed(){cleanup();script.remove();reject(Error(tr("stripe.unavailable","Payment form unavailable")));}
    function loaded(){if(typeof window.Stripe!=="function"){failed();return;}cleanup();resolve(window.Stripe);}
    const timer=setTimeout(failed,15000);
    script.addEventListener("load",loaded,{once:true});script.addEventListener("error",failed,{once:true});
    if(!existing){script.src=STRIPE_JS_URL;script.async=true;document.head.appendChild(script);}
  }).catch(err=>{pending=null;throw err;});
  return pending;
}
export function verifiedTotal(actions,quote){
  const session=actions.getSession(),total=session?.total?.total;
  if(typeof total?.amount!=="string"||!total.amount.trim()||total.amount.length>80||
    !Number.isSafeInteger(total.minorUnitsAmount)||total.minorUnitsAmount!==quote.amount||
    session.currency?.toLowerCase()!==quote.currency)throw Error(tr("stripe.totalMismatch","Payment total could not be verified. Reload checkout."));
  return total.amount;
}
export function appearance(read){
  return {theme:"stripe",variables:{colorPrimary:read("--accent").trim(),colorBackground:read("--surface").trim(),
    colorText:read("--ink").trim(),colorTextSecondary:read("--ink-2").trim(),colorDanger:read("--err").trim(),
    borderRadius:"12px",fontFamily:"system-ui, sans-serif",spacingUnit:"4px"}};
}
export async function initialise(factory,quote,style){
  const mode=/^pk_(test|live)_[A-Za-z0-9]+$/.exec(quote.publishableKey)?.[1];
  // Stripe supplies an opaque session secret; valid values can contain escaped
  // characters. Bind it to the exact quoted session and preserve it verbatim.
  if(!mode||typeof quote.sessionId!=="string"||quote.sessionId.length>255||
    !new RegExp("^cs_"+mode+"_[A-Za-z0-9]+$").test(quote.sessionId)||
    typeof quote.clientSecret!=="string"||quote.clientSecret.length>2048)throw Error("Invalid checkout");
  const prefix=quote.sessionId+"_secret_";
  if(!quote.clientSecret.startsWith(prefix)||! /^[!-~]+$/.test(quote.clientSecret.slice(prefix.length)))throw Error("Invalid checkout");
  const checkout=factory(quote.publishableKey).initCheckoutElementsSdk({clientSecret:quote.clientSecret,elementsOptions:{appearance:style}});
  const result=await checkout.loadActions();
  if(result.type!=="success")throw Error(tr("stripe.unavailable","Payment form unavailable"));
  const total=verifiedTotal(result.actions,quote);
  const element=checkout.createPaymentElement({layout:"tabs",wallets:{applePay:"never",googlePay:"never",link:"never"}});
  return {actions:result.actions,element,total};
}
export async function confirmPayment(actions,quote){
  verifiedTotal(actions,quote);
  const result=await actions.confirm({redirect:"if_required"});
  if(result.type!=="success"){
    const msg=result.error?.message;
    throw Error(typeof msg==="string"&&msg.length<=240&&!/(?:cs_|sk_|rk_|pk_|whsec_)/.test(msg)?msg:tr("stripe.failed","Payment could not be completed. Check your payment details."));
  }
  // Success is not entitlement. The caller must reconcile on the server.
}
