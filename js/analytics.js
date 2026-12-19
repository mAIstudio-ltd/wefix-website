// The reviewed list of analytics events and the only parameters each may carry.
// Every value is checked against a fixed list or shape here, so no email,
// name, account ID, photo, file name, URL, free text or payment detail can
// reach the tag container. Purchase IDs are random UUIDs made by the site.
// Nothing is collected, stored or sent before consent (see analytics-consent.js).
const methods=["google","apple","microsoft","email"];
const oneOf=values=>v=>values.includes(v);
const language=v=>typeof v==="string"&&/^[a-z]{2}$/.test(v);
const packageId=v=>typeof v==="string"&&v.length<=40&&/^[a-z][a-z0-9_-]*$/.exec(v)?.[0]===v;
const uuid=v=>typeof v==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v)&&v!=="00000000-0000-0000-0000-000000000000";
const currency=v=>typeof v==="string"&&/^[A-Z]{3}$/.test(v);
const amount=v=>typeof v==="number"&&Number.isFinite(v)&&v>0&&v<=100000;
const credits=v=>Number.isSafeInteger(v)&&v>0&&v<=100000;
export const eventParams=Object.freeze({
  // Landing page
  photo_tool_open_requested:{},
  waitlist_joined:{},
  pricing_viewed:{},
  language_switched:{language},
  // Sign-in
  sign_in_started:{method:oneOf(methods)},
  sign_in_failed:{reason:oneOf(["failed","not_linked"])},
  sign_up:{method:oneOf(methods)},
  login:{method:oneOf(methods)},
  // Photo tool and account
  photo_selected:{file_type:oneOf(["jpeg","png","webp"]),size_band:oneOf(["under_1mb","1_5mb","5_25mb"])},
  photo_rejected:{reason:oneOf(["type","size","preview"])},
  photo_fix_requested:{fix_mode:oneOf(["restore","upscale","both"]),target_size:oneOf(["4k","2x","4x","custom"]),colorize:oneOf(["yes","no"])},
  buy_credits_clicked:{},
  // Checkout. Recorded on the payment page without any Google code and sent
  // from the next page the customer opens (see queueEvent).
  checkout_cancelled:{},
  begin_checkout:"ecommerce",
  purchase:"ecommerce"
});
export const trackedEvents=Object.freeze(Object.keys(eventParams));
// Kept for the original landing tests and GTM plan.
export const landingInteractionEvents=Object.freeze(["photo_tool_open_requested","waitlist_joined"]);
function ecommerce(event,p){
  if(!p||typeof p!=="object"||!packageId(p.package_id)||!currency(p.currency)||!amount(p.value)||!credits(p.credits))return null;
  if(event==="purchase"&&!uuid(p.transaction_id))return null;
  const out={currency:p.currency,value:p.value,items:[{item_id:p.package_id,item_name:p.credits+" credits",item_category:"credits",price:p.value,quantity:1}]};
  if(event==="purchase")out.transaction_id=p.transaction_id;
  return out;
}
// Returns the exact data layer messages for an allowed event, or null.
export function messages(event,params={}){
  if(typeof event!=="string"||!Object.hasOwn(eventParams,event))return null;
  const schema=eventParams[event];
  if(schema==="ecommerce"){
    const data=ecommerce(event,params);
    // Clear the previous ecommerce object first, as Google recommends.
    return data?[{ecommerce:null},{event,ecommerce:data}]:null;
  }
  const out={};
  for(const [key,check] of Object.entries(schema)){
    const value=params?.[key];
    if(!check(value))return null;
    out[key]=value;
  }
  // GTM merges data layer objects, so clear old parameters before each event.
  return Object.keys(out).length?[{event_params:null},{event,event_params:out}]:[{event,event_params:null}];
}
export function createAnalytics({target,hasConsent,isActive}) {
  return Object.freeze({
    track(event,params) {
      try{
        const list=messages(event,params);
        if(!list||!isActive()||!hasConsent()||!Array.isArray(target.dataLayer))return false;
        for(const m of list)target.dataLayer.push(m);
        return true;
      }catch{
        // A missing/failing optional analytics runtime must not break the
        // customer's underlying interaction (including successful waitlist).
        return false;
      }
    }
  });
}
// Events from pages that never load Google code (checkout) wait in this tab's
// session storage and are sent by the next page that has the tag container.
// Callers only queue after an accepted preference; withdrawal clears it.
export const outboxKey="wefix_analytics_outbox_v1";
const outboxLimit=10,outboxAge=6*60*60*1000;
function readOutbox(storage,now){
  try{
    const list=JSON.parse(storage.getItem(outboxKey)||"[]");
    return Array.isArray(list)?list.filter(e=>e&&typeof e.at==="number"&&now-e.at<outboxAge&&e.at<=now&&messages(e.event,e.params)):[];
  }catch{return [];}
}
// Only the listed parameters are ever stored.
function cleanParams(event,params){
  const schema=eventParams[event];
  const keys=schema==="ecommerce"?["package_id","currency","value","credits",...(event==="purchase"?["transaction_id"]:[])]:Object.keys(schema);
  return Object.fromEntries(keys.map(k=>[k,params?.[k]]));
}
export function queueEvent(storage,event,raw={},now=Date.now()){
  try{
    if(!messages(event,raw))return false;
    const params=cleanParams(event,raw);
    const list=readOutbox(storage,now);
    // A purchase is queued once, however often its status is shown.
    if(event==="purchase"&&list.some(e=>e.event==="purchase"&&e.params.transaction_id===params.transaction_id))return true;
    list.push({event,params,at:now});
    storage.setItem(outboxKey,JSON.stringify(list.slice(-outboxLimit)));
    return true;
  }catch{return false;}
}
export function drainOutbox(storage,analytics,now=Date.now()){
  let sent=0;
  try{
    const list=readOutbox(storage,now);
    storage.removeItem(outboxKey);
    for(const e of list)if(analytics.track(e.event,e.params))sent++;
  }catch{}
  return sent;
}
export function clearOutbox(storage){
  try{storage.removeItem(outboxKey);storage.removeItem(pendingSignInKey);}catch{}
}
// The sign-in method chosen, kept in this tab until the account page can ask
// the server whether that sign-in created a new account.
export const pendingSignInKey="wefix_analytics_signin_v1";
export function rememberSignIn(storage,method,now=Date.now()){
  try{if(methods.includes(method))storage.setItem(pendingSignInKey,JSON.stringify({method,at:now}));}catch{}
}
export function takeSignIn(storage,now=Date.now()){
  try{
    const value=JSON.parse(storage.getItem(pendingSignInKey)||"null");
    if(!value||!methods.includes(value.method)||typeof value.at!=="number"||value.at>now||now-value.at>30*60*1000){storage.removeItem(pendingSignInKey);return "";}
    return value.method;
  }catch{return "";}
}
export function forgetSignIn(storage){try{storage.removeItem(pendingSignInKey);}catch{}}
