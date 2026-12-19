// WeFix one-time Checkout Elements, following RT's pinned Dahlia contract.
import {createHmac,timingSafeEqual} from "node:crypto";
export const API_VERSION="2026-06-24.dahlia";
export const STRIPE_JS="https://js.stripe.com/dahlia/stripe.js";
const fail=()=>Object.assign(new Error("Payment service unavailable"),{status:503});
const matches=(pattern,value,max=512)=>typeof value==="string"&&value.length<=max&&pattern.exec(value)?.[0]===value;
const MAX_STRIPE_RESPONSE=4*1024*1024;
async function boundedResponse(response){
  if(!response?.ok||!response.body){if(response?.body)await response.body.cancel().catch(()=>{});throw fail();}
  const reader=response.body.getReader(),chunks=[];let bytes=0,complete=false;
  try{
    const declared=response.headers.get("content-length");
    if(declared!==null&&(!/^[0-9]+$/.test(declared)||Number(declared)>MAX_STRIPE_RESPONSE))throw fail();
    while(true){
      const {value,done}=await reader.read();
      if(done){complete=true;break;}
      if(!(value instanceof Uint8Array)||bytes+value.byteLength>MAX_STRIPE_RESPONSE)throw fail();
      bytes+=value.byteLength;chunks.push(value);
    }
    const parsed=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks,bytes)));
    if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw fail();
    return parsed;
  }finally{
    if(!complete)await reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
}
// Dynamic payment methods: the Stripe Dashboard decides which methods show
// (cards, Apple Pay, Google Pay, Link, iDEAL, Bancontact, Bizum, Klarna...).
// Exclude methods that settle days later or stay reversible for weeks
// (bank debits, bank transfers, vouchers): a poor fit for instant credits.
export const EXCLUDED_PAYMENT_METHODS=Object.freeze(["sepa_debit","bacs_debit","us_bank_account","acss_debit","au_becs_debit","customer_balance","boleto","oxxo","konbini","multibanco"]);
export function paymentConfig(env=process.env){
  const mode=env.STRIPE_MODE;
  if(!["test","live"].includes(mode)||!matches(new RegExp("^(sk|rk)_"+mode+"_[A-Za-z0-9]+$"),env.STRIPE_SECRET_KEY)||
     !matches(new RegExp("^pk_"+mode+"_[A-Za-z0-9]+$"),env.STRIPE_PUBLISHABLE_KEY)||
     !matches(/^whsec_[A-Za-z0-9]+$/,env.STRIPE_WEBHOOK_SECRET)||!matches(/^acct_[A-Za-z0-9]+$/,env.STRIPE_ACCOUNT_ID,255))
    throw fail();
  let packages;
  if(typeof env.WEFIX_CREDIT_PACKAGES!=="string"||Buffer.byteLength(env.WEFIX_CREDIT_PACKAGES)>8192)throw fail();
  try{packages=JSON.parse(env.WEFIX_CREDIT_PACKAGES);}catch{throw fail();}
  if(!Array.isArray(packages)||packages.length<1||packages.length>20)throw fail();
  const ids=new Set(),prices=new Set();
  for(const p of packages){
    if(!p||typeof p!=="object"||Array.isArray(p)||Object.keys(p).sort().join(",")!=="amount,credits,currency,id,price"||
      !matches(/^[a-z][a-z0-9_-]{0,39}$/,p.id,40)||!matches(/^price_[A-Za-z0-9]+$/,p.price,255)||
      !Number.isSafeInteger(p.credits)||p.credits<1||p.credits>100000||
      !Number.isSafeInteger(p.amount)||p.amount<1||p.amount>99999999||!["eur","usd","gbp","cad","aud"].includes(p.currency)||
      ids.has(p.id)||prices.has(p.price))throw fail();
    ids.add(p.id);prices.add(p.price);
  }
  return {mode,secret:env.STRIPE_SECRET_KEY,publishable:env.STRIPE_PUBLISHABLE_KEY,
    webhook:env.STRIPE_WEBHOOK_SECRET,account:env.STRIPE_ACCOUNT_ID,packages};
}
export function stripeClient(config,fetchImpl=fetch){
  async function request(path,{method="GET",params={},key}={}){
    const body=new URLSearchParams(Object.entries(params).map(([k,v])=>[k,String(v)]));
    let response;
    try{response=await fetchImpl("https://api.stripe.com/v1"+path+(method==="GET"&&body.size?"?"+body:""),{
      method,redirect:"error",signal:AbortSignal.timeout(15000),headers:{
        authorization:"Bearer "+config.secret,"Stripe-Version":API_VERSION,
        ...(method==="POST"?{"content-type":"application/x-www-form-urlencoded"}:{}),
        ...(key?{"Idempotency-Key":key}:{})},...(method==="POST"?{body}:{})});
      return await boundedResponse(response);
    }catch{throw fail();}
  }
  async function account(){const a=await request("/account");if(a.id!==config.account)throw fail();}
  async function price(p){
    const v=await request("/prices/"+encodeURIComponent(p.price));
    if(v.id!==p.price||v.active!==true||v.type!=="one_time"||v.unit_amount!==p.amount||
      v.currency!==p.currency||v.livemode!==(config.mode==="live")||v.billing_scheme!=="per_unit")throw fail();
    return v;
  }
  return {account,price,
    createCustomer:row=>request("/customers",{method:"POST",key:"wefix-customer-"+row.reference,params:{
      email:row.email,"metadata[wefix_customer_ref]":row.reference}}),
    customer:id=>request("/customers/"+encodeURIComponent(id)),
    setPreferredLocale:(id,locale)=>{
      if(!matches(/^cus_[A-Za-z0-9]+$/,id,255)||!/^[a-z]{2}$/.test(locale))throw fail();
      return request("/customers/"+encodeURIComponent(id),{method:"POST",params:{"preferred_locales[0]":locale}});
    },
    cardMethods:customer=>request("/payment_methods",{params:{customer,type:"card",limit:100}}),
    createCardSetup:(customer,key)=>request("/setup_intents",{method:"POST",key,params:{customer,usage:"on_session","payment_method_types[0]":"card","metadata[wefix_card_setup]":"v1"}}),
    cardSetup:id=>request("/setup_intents/"+encodeURIComponent(id)),
    cardMethod:id=>request("/payment_methods/"+encodeURIComponent(id)),
    updateCardMethod:(id,params)=>request("/payment_methods/"+encodeURIComponent(id),{method:"POST",params}),
    defaultCard:(customer,id)=>request("/customers/"+encodeURIComponent(customer),{method:"POST",params:{"invoice_settings[default_payment_method]":id}}),
    detachCard:id=>request("/payment_methods/"+encodeURIComponent(id)+"/detach",{method:"POST"}),
    customersByReference:reference=>{
      if(!matches(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/,reference,36))throw fail();
      return request("/customers/search",{params:{query:'metadata["wefix_customer_ref"]:"'+reference+'"',limit:2}});
    },
    create:async(p,origin)=>request("/checkout/sessions",{method:"POST",key:"wefix-purchase-"+p.id,params:{
      mode:"payment",ui_mode:"elements",
      ...Object.fromEntries(EXCLUDED_PAYMENT_METHODS.map((type,i)=>["excluded_payment_method_types["+i+"]",type])),
      "line_items[0][price]":p.price_id,"line_items[0][quantity]":1,
      ...(p.stripe_customer_id?{customer:p.stripe_customer_id}:{customer_email:p.email}),client_reference_id:p.id,"metadata[wefix_purchase_id]":p.id,
      "payment_intent_data[metadata][wefix_purchase_id]":p.id,
      ...(p.save_payment_method===true&&p.stripe_customer_id&&config.mode==="test"?{"saved_payment_method_options[payment_method_save]":"enabled"}:{}),
      return_url:origin+"/billing/return?session_id={CHECKOUT_SESSION_ID}"}}),
    session:id=>request("/checkout/sessions/"+encodeURIComponent(id)),
    sessionsForCustomer:(customer,since,cursor)=>request("/checkout/sessions",{params:{customer,"created[gte]":since,limit:100,...(cursor?{starting_after:cursor}:{})}}),
    expire:(id,purchaseId)=>request("/checkout/sessions/"+encodeURIComponent(id)+"/expire",{method:"POST",key:"wefix-expire-"+purchaseId}),
    charge:id=>request("/charges/"+encodeURIComponent(id)),
    paymentIntent:id=>request("/payment_intents/"+encodeURIComponent(id),{params:{"expand[0]":"latest_charge"}}),
    refund:id=>request("/refunds/"+encodeURIComponent(id)),
    refundsForCharge:id=>request("/refunds",{params:{charge:id,limit:1}}),
    disputesForCharge:id=>request("/disputes",{params:{charge:id,limit:1}}),
    items:id=>request("/checkout/sessions/"+encodeURIComponent(id)+"/line_items",{params:{limit:2}})
  };
}
export function verifyEvent(raw,header,secret,now=Math.floor(Date.now()/1000)){
  const invalid=()=>Object.assign(new Error("Invalid webhook"),{status:400});
  if(!Buffer.isBuffer(raw)||raw.length>262144||typeof header!=="string"||header.length>4096)throw invalid();
  const parts=header.split(",").map(x=>x.trim());
  const stamps=parts.filter(x=>x.startsWith("t="));
  if(stamps.length!==1||!/^t=[0-9]{10}$/.test(stamps[0]))throw invalid();
  const timestamp=stamps[0].slice(2);
  if(Math.abs(now-Number(timestamp))>300)throw invalid();
  const digest=createHmac("sha256",secret).update(timestamp+".").update(raw).digest();
  if(!parts.some(x=>/^v1=[a-f0-9]{64}$/.test(x)&&timingSafeEqual(digest,Buffer.from(x.slice(3),"hex"))))throw invalid();
  let event;try{event=JSON.parse(raw.toString("utf8"));}catch{throw invalid();}
  if(!event||typeof event!=="object"||Array.isArray(event)||!matches(/^evt_[A-Za-z0-9]+$/,event.id,255)||
    !matches(/^[a-z][a-z0-9_.]*$/,event.type,128)||typeof event.livemode!=="boolean"||
    !event.data?.object||typeof event.data.object!=="object"||Array.isArray(event.data.object))throw invalid();
  return event;
}
export function paidSession(p,s,items,mode){
  if(!["test","live"].includes(mode)||!p||!s||!items||!Array.isArray(items.data)||items.data.length!==1)return false;
  const item=items.data[0];
  return s.id===p.session_id&&matches(new RegExp("^cs_"+mode+"_[A-Za-z0-9]+$"),s.id,255)&&s.mode==="payment"&&s.status==="complete"&&s.payment_status==="paid"&&
    (!p.stripe_customer_id||s.customer===p.stripe_customer_id)&&s.livemode===(mode==="live")&&s.client_reference_id===p.id&&s.metadata?.wefix_purchase_id===p.id&&
    s.amount_total===p.amount&&s.currency===p.currency&&matches(/^pi_[A-Za-z0-9]+$/,s.payment_intent,255)&&
    items.has_more===false&&!!item&&item.quantity===1&&item.price?.id===p.price_id&&item.amount_total===p.amount;
}
