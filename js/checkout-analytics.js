// Runs on the payment pages, which never load Google code. With an accepted
// analytics preference, checkout steps are kept in this tab and sent by the
// next page that loads the tag container (see analytics.js queueEvent).
// Test payments are recorded only on UAT, never in production analytics.
import {browserPreference} from "./analytics-consent.js";
import {queueEvent} from "./analytics.js";
const events={"wefix:checkout-started":"begin_checkout","wefix:purchase-verified":"purchase","wefix:checkout-cancelled":"checkout_cancelled"};
export function bindCheckoutAnalytics(doc,win){
  const handler=event=>{
    const name=events[event.type],d=event.detail||{};
    if(!name||browserPreference(doc)!=="accepted")return false;
    if(d.mode!=="live"&&win.location.hostname!=="uat.wefix.pics")return false;
    let storage;try{storage=win.sessionStorage;}catch{return false;}
    if(name==="checkout_cancelled")return queueEvent(storage,name);
    const params={package_id:d.packageId,currency:String(d.currency||"").toUpperCase(),value:d.amount/100,credits:d.credits};
    if(name==="purchase")params.transaction_id=d.purchaseId;
    return queueEvent(storage,name,params);
  };
  for(const type of Object.keys(events))doc.addEventListener(type,handler);
  return handler;
}
if(typeof window!=="undefined"&&typeof document!=="undefined")bindCheckoutAnalytics(document,window);
