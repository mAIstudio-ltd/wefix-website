import test from "node:test";
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {paymentConfig,stripeClient,verifyEvent,paidSession,API_VERSION,EXCLUDED_PAYMENT_METHODS} from "../server/stripe.mjs";
import {allocateCredits} from "../server/credit-allocation.mjs";
import {purchases} from "../server/purchases.mjs";
const id="f83dd588-19e4-443f-8ab3-023a25fe1812";
const pkg={id:"small",price:"price_Example",amount:500,currency:"eur",credits:100};
const env={STRIPE_MODE:"test",STRIPE_SECRET_KEY:"rk_test_example",STRIPE_PUBLISHABLE_KEY:"pk_test_example",
  STRIPE_WEBHOOK_SECRET:"whsec_example",STRIPE_ACCOUNT_ID:"acct_example",WEFIX_CREDIT_PACKAGES:JSON.stringify([pkg])};
const config=paymentConfig(env);
const p={id,session_id:"cs_test_example",price_id:pkg.price,amount:pkg.amount,currency:pkg.currency,
  credits:pkg.credits,subject:"subject",email:"test@example.invalid"};
const s={id:p.session_id,mode:"payment",status:"complete",payment_status:"paid",livemode:false,
  client_reference_id:id,metadata:{wefix_purchase_id:id},amount_total:500,currency:"eur",payment_intent:"pi_example"};
const items={has_more:false,data:[{quantity:1,price:{id:pkg.price},amount_total:500}]};
test("configuration is explicit, bounded and rejects mismatched modes and duplicate prices",()=>{
  assert.equal(config.packages[0].credits,100);
  assert.throws(()=>paymentConfig({...env,STRIPE_SECRET_KEY:"sk_live_example"}));
  assert.throws(()=>paymentConfig({...env,WEFIX_CREDIT_PACKAGES:JSON.stringify([pkg,{...pkg,id:"other"}])}));
  assert.throws(()=>paymentConfig({...env,WEFIX_CREDIT_PACKAGES:JSON.stringify([{...pkg,credits:true}])}));
});
test("Stripe account, Price and Checkout Session use the pinned API and stable idempotency key",async()=>{
  const calls=[];
  const stripe=stripeClient(config,async(url,opt)=>{
    calls.push({url,opt});
    const body=url.endsWith("/account")?{id:config.account}:url.includes("/prices/")?
      {id:pkg.price,active:true,type:"one_time",unit_amount:500,currency:"eur",livemode:false,billing_scheme:"per_unit"}:s;
    return Response.json(body);
  });
  await stripe.account();await stripe.price(pkg);await stripe.create(p,"https://wefix.pics");
  assert.equal(calls[2].opt.headers["Stripe-Version"],API_VERSION);
  assert.equal(calls[2].opt.headers["Idempotency-Key"],"wefix-purchase-"+id);
  assert.equal(calls[2].opt.body.get("mode"),"payment");
  assert.equal(calls[2].opt.body.get("ui_mode"),"elements");
  assert.equal(calls[2].opt.body.get("line_items[0][price]"),pkg.price);
  // Dynamic payment methods (wallets, Link, local methods) come from the
  // Dashboard; slow-settling debits, transfers and vouchers are excluded.
  assert.equal(calls[2].opt.body.has("payment_method_types[0]"),false);
  assert.deepEqual(calls[2].opt.body.getAll("excluded_payment_method_types[0]"),["sepa_debit"]);
  assert.deepEqual(EXCLUDED_PAYMENT_METHODS.map((_,i)=>calls[2].opt.body.get("excluded_payment_method_types["+i+"]")),[...EXCLUDED_PAYMENT_METHODS]);
  for(const type of ["sepa_debit","bacs_debit","us_bank_account","customer_balance"])assert.ok(EXCLUDED_PAYMENT_METHODS.includes(type));
  for(const type of ["card","link","ideal","bancontact","bizum","klarna"])assert.equal(EXCLUDED_PAYMENT_METHODS.includes(type),false);
  assert.equal(calls[2].opt.body.get("return_url"),"https://wefix.pics/billing/return?session_id={CHECKOUT_SESSION_ID}");
  await assert.rejects(stripeClient(config,async()=>Response.json({id:"acct_other"})).account());
  await assert.rejects(stripeClient(config,async()=>Response.json({id:pkg.price,unit_amount:1})).price(pkg));
});
test("new opted-in Checkout reservations offer Stripe saving without changing legacy idempotent request parameters",async()=>{
  const requests=[];
  const stripe=stripeClient(config,async(_url,opt)=>{requests.push(opt);return Response.json(s);});
  const owned={...p,stripe_customer_id:"cus_example"};
  await stripe.create(owned,"https://wefix.pics");
  await stripe.create({...owned,save_payment_method:true},"https://wefix.pics");
  await stripe.create({...owned,save_payment_method:true},"https://wefix.pics");
  assert.equal(requests[0].body.has("saved_payment_method_options[payment_method_save]"),false);
  assert.equal(requests[1].body.get("saved_payment_method_options[payment_method_save]"),"enabled");
  assert.equal(requests[1].body.get("customer"),"cus_example");
  assert.equal(requests[1].body.has("payment_intent_data[setup_future_usage]"),false);
  assert.equal(requests[1].body.toString(),requests[2].body.toString());
  assert.equal(requests[1].headers["Idempotency-Key"],requests[2].headers["Idempotency-Key"]);
  const live=stripeClient({...config,mode:"live"},async(_url,opt)=>{requests.push(opt);return Response.json(s);});
  await live.create({...owned,save_payment_method:true},"https://wefix.pics");
  assert.equal(requests[3].body.has("saved_payment_method_options[payment_method_save]"),false);
});
test("raw body signature, timestamp and strict hex length",()=>{
  const raw=Buffer.from(JSON.stringify({id:"evt_example",type:"checkout.session.completed",livemode:false,data:{object:s}}));
  const now=1700000000;
  const sig=createHmac("sha256",config.webhook).update(now+".").update(raw).digest("hex");
  const header="t="+now+",v1="+sig;
  assert.equal(verifyEvent(raw,header,config.webhook,now).id,"evt_example");
  assert.throws(()=>verifyEvent(Buffer.concat([raw,Buffer.from(" ")]),header,config.webhook,now));
  assert.throws(()=>verifyEvent(raw,header,config.webhook,now+301));
  assert.throws(()=>verifyEvent(raw,header+"a",config.webhook,now));
});
test("payment proof binds mode, owner reference, amount, currency and exact line item",()=>{
  assert.equal(paidSession(p,s,items,"test"),true);
  for(const delta of [{payment_status:"unpaid"},{livemode:true},{amount_total:499},{currency:"usd"},{client_reference_id:"other"},{payment_intent:null}])
    assert.equal(paidSession(p,{...s,...delta},items,"test"),false);
  assert.equal(paidSession(p,s,{...items,has_more:true},"test"),false);
});
test("credit transport uses separate secret, fresh nonce and stable purchase ID",async()=>{
  const e={MAI_WEFIX_CONTROL_URL:"https://control.example.invalid",MAI_WEFIX_SERVICE_SECRET:"a".repeat(48),MAI_WEFIX_CREDIT_SECRET:"b".repeat(48)};
  const nonces=[];
  const transport=async(url,opt)=>{
    assert.equal(url,e.MAI_WEFIX_CONTROL_URL+"/internal/wefix/v1/grant-credits");
    const h=opt.headers;nonces.push(h["x-wefix-nonce"]);
    const expected=createHmac("sha256",e.MAI_WEFIX_CREDIT_SECRET).update(h["x-wefix-timestamp"]+"\n"+h["x-wefix-nonce"]+"\n/internal/wefix/v1/grant-credits\n"+opt.body).digest("hex");
    assert.equal(h["x-wefix-signature"],expected);
    assert.deepEqual(JSON.parse(opt.body).input,{purchase_id:id,credits:100});
    return Response.json({purchase_id:id,credits:100,state:"granted"});
  };
  assert.equal(await allocateCredits(p,e,transport),"granted");
  assert.equal(await allocateCredits(p,e,transport),"granted");
  assert.notEqual(nonces[0],nonces[1]);
  await assert.rejects(allocateCredits(p,{...e,MAI_WEFIX_CREDIT_SECRET:e.MAI_WEFIX_SERVICE_SECRET},transport));
});
test("fulfilment records a retry on lost allocation response and succeeds on next delivery",async()=>{
  let attempts=0,fulfilled=false,retried=false;
  const pool={query:async(sql,args)=>{
    if(sql.startsWith("WITH candidate"))return {rows:[{...p,payment_intent:"pi_example",attempts:++attempts}]};
    if(sql.includes("interval '5 minutes'")){retried=true;return {rowCount:1};}
    if(sql.startsWith("SELECT 1 FROM wefix_purchases"))return {rowCount:1};
    if(sql.includes("SET state=$2")){fulfilled=args[1]==="fulfilled";return {rowCount:1};}
    throw Error("Unexpected query");
  }};
  const service=purchases(pool,{...noRiskLists,account:async()=>{},paymentIntent:async()=>riskIntent()},config,async()=>{if(attempts===1)throw Error("lost");return "granted";},null,"https://wefix.pics");
  assert.equal(await service.retryOne(),true);assert.equal(retried,true);assert.equal(fulfilled,false);
  assert.equal(await service.retryOne(),true);assert.equal(fulfilled,true);
});

test("owner-scoped return rejects foreign sessions before Stripe access",async()=>{
  let queried=false;
  const pool={query:async(sql,args)=>{
    queried=true;
    assert.match(sql,/session_id=\$1 AND user_id=\$2 AND subject=\$3/);
    assert.deepEqual(args,[p.session_id,"customer","subject",config.account,config.mode]);
    return {rows:[]};
  }};
  const stripe={account:async()=>assert.fail("foreign session must not access Stripe")};
  const svc=purchases(pool,stripe,config,null,null,"https://wefix.pics");
  await assert.rejects(svc.returnStatus(p.session_id,{id:"customer",subject:"subject"}),{status:404});
  assert.equal(queried,true);
});
test("purchase history and status expose only customer-safe fields",async()=>{
  const row={...p,user_id:"customer",package_id:"small",state:"fulfilled",created_at:"2026-12-01T00:00:00Z",payment_intent:"pi_example"};
  const user={id:"customer",subject:"subject"};
  const pool={query:async(sql,args)=>{
    assert.match(sql,/user_id=\$[12] AND subject=\$[23]/);
    return {rows:[row]};
  }};
  const svc=purchases(pool,{},config,null,null,"https://wefix.pics");
  const expected={id,packageId:"small",credits:100,amount:500,currency:"eur",state:"fulfilled",createdAt:row.created_at};
  assert.deepEqual(await svc.status(id,user),expected);
  assert.deepEqual(await svc.history(user),{items:[expected],nextCursor:null});
});

test("pending reconciliation is scoped, leased and recovers a paid session",async()=>{
  const calls=[];
  const pool={query:async(sql,args)=>{
    calls.push({sql,args});
    if(sql.startsWith("WITH candidate"))return {rows:[{id,session_id:p.session_id,state:"pending",reconcile_attempts:2}]};
    if(sql.startsWith("SELECT *"))return {rows:[{...p,state:"pending"}]};
    return {rowCount:1};
  }};
  const stripe={account:async()=>{},session:async()=>s,items:async()=>items};
  const svc=purchases(pool,stripe,config,async()=>assert.fail("pending reconciliation must not grant credits"),null,"https://wefix.pics");
  assert.equal(await svc.reconcilePendingOne(),true);
  assert.match(calls[0].sql,/session_id IS NOT NULL/);
  assert.match(calls[0].sql,/SKIP LOCKED/);
  assert.deepEqual(calls[0].args,[config.account,config.mode]);
  assert.ok(calls.some(c=>c.sql.includes("state='paid'")&&c.args[2]===s.payment_intent));
});
test("pending reconciliation retries provider errors and rejects mismatched purchase references",async()=>{
  for(const stripe of [{account:async()=>{throw Error("offline");}},
    {account:async()=>{},session:async()=>({...s,metadata:{wefix_purchase_id:"efc9c010-99a2-4c09-9da2-160a49f409a1"}})}]){
    const calls=[];
    const pool={query:async(sql,args)=>{
      calls.push({sql,args});
      if(sql.startsWith("WITH candidate"))return {rows:[{id,session_id:p.session_id,state:"pending",reconcile_attempts:3}]};
      return {rowCount:1};
    }};
    const svc=purchases(pool,stripe,config,null,null,"https://wefix.pics");
    assert.equal(await svc.reconcilePendingOne(),true);
    assert.equal(calls.length,2);
    assert.match(calls[1].sql,/5 minutes/);
    assert.deepEqual(calls[1].args,[id,3]);
  }
});
test("expiry requires matching provider evidence and cannot overwrite a paid row",async()=>{
  const calls=[];
  const pool={query:async(sql,args)=>{
    calls.push({sql,args});
    if(sql.startsWith("SELECT *"))return {rows:[{...p,state:"pending"}]};
    return {rowCount:1};
  }};
  const stripe={account:async()=>{},session:async()=>({...s,status:"expired",payment_status:"unpaid"})};
  const svc=purchases(pool,stripe,config,null,null,"https://wefix.pics");
  assert.equal(await svc.reconcile(p.session_id),false);
  assert.match(calls[1].sql,/state='expired'.*state='pending'/);
  assert.deepEqual(calls[1].args,[id,p.session_id]);
});
test("delayed payment stays pending while processing and closes without credits once it fails",async()=>{
  for(const [status,closes] of [["processing",false],["succeeded",false],["requires_payment_method",true],["canceled",true]]){
    const calls=[];
    const pool={query:async(sql,args)=>{
      calls.push({sql,args});
      if(sql.startsWith("SELECT *"))return {rows:[{...p,state:"pending"}]};
      return {rowCount:1};
    }};
    const stripe={account:async()=>{},session:async()=>({...s,status:"complete",payment_status:"unpaid"}),
      paymentIntent:async i=>({id:i,status,metadata:{wefix_purchase_id:id}}),
      items:async()=>{throw Error("must not read paid evidence");}};
    const svc=purchases(pool,stripe,config,null,null,"https://wefix.pics");
    assert.equal(await svc.reconcile(p.session_id),false);
    const writes=calls.filter(c=>c.sql.startsWith("UPDATE"));
    assert.equal(writes.length,closes?1:0,status);
    if(closes){assert.match(writes[0].sql,/state='expired'.*state='pending'/);assert.deepEqual(writes[0].args,[id,p.session_id]);}
    assert.equal(calls.some(c=>/state='paid'/.test(c.sql)),false);
  }
  // A failed intent bound to another purchase is never used to close this one.
  const calls=[];
  const pool={query:async(sql,args)=>{calls.push(sql);return sql.startsWith("SELECT *")?{rows:[{...p,state:"pending"}]}:{rowCount:1};}};
  const stripe={account:async()=>{},session:async()=>({...s,status:"complete",payment_status:"unpaid"}),
    paymentIntent:async i=>({id:i,status:"canceled",metadata:{wefix_purchase_id:"other"}})};
  assert.equal(await purchases(pool,stripe,config,null,null,"https://wefix.pics").reconcile(p.session_id),false);
  assert.equal(calls.some(sql=>sql.startsWith("UPDATE")),false);
});

test("receipt ownership and provider evidence are checked before exposing a hosted link",async()=>{
  const user={id:"customer",subject:"subject"},row={...p,user_id:user.id,state:"fulfilled",payment_intent:"pi_example",stripe_customer_id:"cus_example"};
  const charge={id:"ch_example",customer:"cus_example",payment_intent:row.payment_intent,paid:true,status:"succeeded",amount:p.amount,currency:p.currency,livemode:false,receipt_url:"https://pay.stripe.com/receipts/example"};
  const intent={id:row.payment_intent,customer:"cus_example",status:"succeeded",livemode:false,metadata:{wefix_purchase_id:id},amount_received:p.amount,currency:p.currency,latest_charge:charge};
  let limited=false;
  const pool={query:async(sql,args)=>sql.startsWith("INSERT INTO wefix_checkout_limits")?{rowCount:limited?0:1}:{rows:args[1]===user.id?[row]:[]}};
  let accesses=0;
  const stripe={account:async()=>{accesses++;},paymentIntent:async()=>intent};
  const svc=purchases(pool,stripe,config,null,null,"https://wefix.pics");
  await assert.rejects(svc.receipt(id,{...user,id:"other"}),{status:404});
  assert.equal(accesses,0);
  assert.deepEqual(await svc.receipt(id,user),{url:charge.receipt_url});
  limited=true;const before=accesses;await assert.rejects(svc.receipt(id,user),{status:429});assert.equal(accesses,before);limited=false;
  await assert.rejects(purchases(pool,{...stripe,paymentIntent:async()=>({...intent,customer:"cus_other"})},config,null,null,"https://wefix.pics").receipt(id,user),{status:409});
  for(const delta of [{receipt_url:"https://pay.stripe.com.evil.invalid/receipts/example"},{receipt_url:"https://pay.stripe.com/other"},{paid:false},{amount:1},{payment_intent:"pi_other"},{id:"bad"},{customer:"cus_other"}]){
    const invalid=purchases(pool,{...stripe,paymentIntent:async()=>({...intent,latest_charge:{...charge,...delta}})},config,null,null,"https://wefix.pics");
    await assert.rejects(invalid.receipt(id,user));
  }
  row.state="pending";
  await assert.rejects(svc.receipt(id,user),{status:404});
});

const emptyRiskList=async()=>({object:"list",data:[],has_more:false});
const noRiskLists={refundsForCharge:emptyRiskList,disputesForCharge:emptyRiskList};
function riskIntent(delta={}){
  return {id:"pi_example",status:"succeeded",livemode:false,metadata:{wefix_purchase_id:id},amount_received:p.amount,currency:p.currency,
    latest_charge:{id:"ch_example",payment_intent:"pi_example",paid:true,status:"succeeded",amount:p.amount,currency:p.currency,livemode:false,amount_refunded:0,disputed:false,...delta}};
}
test("refund and dispute notifications hold the purchase without reversing credits",async()=>{
  for(const [type,object,delta] of [
    ["charge.refunded",{id:"ch_example",payment_intent:"pi_example"},{amount_refunded:100}],
    ["refund.updated",{id:"re_example",payment_intent:"pi_example",charge:"ch_example"},{amount_refunded:500}],
    ["charge.dispute.closed",{id:"dp_example",payment_intent:"pi_example",charge:"ch_example"},{disputed:false}]]){
    const calls=[];
    const pool={query:async(sql,args)=>{calls.push({sql,args});return sql.startsWith("SELECT *")?{rows:[{...p,state:"fulfilled",payment_intent:"pi_example"}]}:{rowCount:1};}};
    const svc=purchases(pool,{...noRiskLists,account:async()=>{},paymentIntent:async()=>riskIntent(delta)},config,async()=>assert.fail("no allocation"),null,"https://wefix.pics");
    const event={id:"evt_example",type,livemode:false,data:{object}};
    assert.equal(await svc.webhook(event),true);
    assert.match(calls[1].sql,/ON CONFLICT DO NOTHING/);
    assert.match(calls[1].sql,/state='review'/);
    assert.deepEqual(calls[1].args,[config.account,config.mode,event.id,id,"pi_example",type,delta.amount_refunded||0,delta.disputed||false]);
    await assert.rejects(svc.webhook({...event,livemode:true}),{status:400});
    await assert.rejects(svc.webhook({...event,data:{object:{...object,payment_intent:"pi_other"}}}),{status:409});
  }
});
test("credit fulfilment checks provider risk and current lease before dispatch",async()=>{
  for(const [delta,current,grants] of [[{amount_refunded:1},true,0],[{disputed:true},true,0],[{},false,0],[{},true,1]]){
    let allocated=0;
    const calls=[],pool={query:async(sql,args)=>{
      calls.push({sql,args});
      if(sql.startsWith("WITH candidate"))return {rows:[{...p,payment_intent:"pi_example",attempts:1}]};
      if(sql.startsWith("SELECT 1"))return {rowCount:current?1:0};
      return {rowCount:1};
    }};
    const svc=purchases(pool,{...noRiskLists,account:async()=>{},paymentIntent:async()=>riskIntent(delta)},config,async()=>{allocated++;return "granted";},null,"https://wefix.pics");
    assert.equal(await svc.retryOne(),true);assert.equal(allocated,grants);
    if(delta.amount_refunded||delta.disputed)assert.ok(calls.some(c=>c.sql.includes("state='review'")));
  }
});

test("recovery is owner scoped and permits only matching open unpaid sessions",async()=>{
  const user={id:"customer",subject:"subject"},row={...p,user_id:user.id,package_id:"small",state:"pending",created_at:new Date().toISOString()};
  for(const [delta,resumable] of [[{},true],[{payment_status:"paid"},false],[{amount_total:1},false],[{livemode:true},false],[{status:"complete"},false]]){
    const provider={...s,status:"open",payment_status:"unpaid",client_secret:"cs_test_example_secret_example",...delta};
    let accesses=0;
    const pool={query:async(sql,args)=>{
      if(sql.startsWith("INSERT INTO wefix_checkout_limits"))return {rowCount:1};
      if(sql.includes("user_id=$2")&&args[1]!==user.id)return {rows:[]};
      return {rows:[row]};
    }};
    const svc=purchases(pool,{account:async()=>{},session:async()=>{accesses++;return provider;},paymentIntent:async i=>({id:i,status:"processing",metadata:{wefix_purchase_id:id}})},config,null,null,"https://wefix.pics");
    await assert.rejects(svc.recover(id,{...user,id:"other"}),{status:404});
    assert.equal(accesses,0);
    const result=await svc.recover(id,user);
    assert.equal(result.resumable,resumable);
    assert.equal(result.id,id);
    assert.equal(Object.hasOwn(result,"client_secret"),false);
  }
});
test("outstanding purchase is scoped and exposes no provider secret",async()=>{
  const user={id:"customer",subject:"subject"};
  const pool={query:async(sql,args)=>{
    assert.match(sql,/state IN \('pending','paid'\)/);
    assert.deepEqual(args,[user.id,user.subject,config.account,config.mode]);
    return {rows:[{...p,state:"pending",package_id:"small"}]};
  }};
  const result=await purchases(pool,{},config,null,null,"https://wefix.pics").outstanding(user);
  assert.equal(result.id,id);
  assert.equal(Object.hasOwn(result,"session_id"),false);
});

test("checkout budget rejects exhausted customer before contacting Stripe",async()=>{
  const user={id:"customer",subject:"subject",email:"test@example.invalid"};
  const calls=[];
  const conn={query:async(sql,args)=>{
    calls.push({sql,args});
    if(sql.includes("wefix_checkout_limits")){
      assert.deepEqual(args,[user.id,config.account,config.mode]);
      assert.match(sql,/attempts<10/);
      return {rowCount:0};
    }
    return {rowCount:0};
  },release:()=>calls.push({sql:"release"})};
  const svc=purchases({connect:async()=>conn},{account:async()=>assert.fail("rate limited request must not contact Stripe")},config,null,async()=>assert.fail("no provision"),"https://wefix.pics");
  await assert.rejects(svc.start(user,"small",id),{status:429});
  assert.ok(calls.some(x=>x.sql==="ROLLBACK"));
  assert.equal(calls.at(-1).sql,"release");
  assert.ok(!calls.some(x=>x.sql.startsWith("INSERT INTO wefix_purchases")));
});
test("checkout reserves purchase and commits its budget before provider requests",async()=>{
  const user={id:"customer",subject:"subject",email:"test@example.invalid"};
  const row={...p,user_id:user.id,package_id:"small",state:"pending",created_at:new Date().toISOString()};
  let committed=false;
  const conn={query:async(sql)=>{
    if(sql==="COMMIT")committed=true;
    return {rowCount:sql.includes("wefix_checkout_limits")?1:0};
  },release:()=>{}};
  const pool={connect:async()=>conn,query:async(sql)=>sql.startsWith("SELECT")?{rows:[row]}:{rowCount:1}};
  const stripe={account:async()=>assert.equal(committed,true),price:async()=>{},session:async()=>({...s,status:"open",payment_status:"unpaid",client_secret:"cs_test_example_secret_example"})};
  const result=await purchases(pool,stripe,config,null,async()=>{},"https://wefix.pics").start(user,"small",id);
  assert.equal(result.id,id);
  assert.equal(result.sessionId,p.session_id);
});

test("persistent customer uses stable provider key and checkout binds customer without email override",async()=>{
  const calls=[],customer={id:"cus_example",livemode:false,metadata:{wefix_customer_ref:id}};
  const stripe=stripeClient(config,async(url,opt)=>{calls.push({url,opt});return Response.json(url.endsWith("/customers")?customer:s);});
  await stripe.createCustomer({reference:id,email:p.email});
  await stripe.createCustomer({reference:id,email:p.email});
  await stripe.create({...p,stripe_customer_id:customer.id},"https://wefix.pics");
  assert.equal(calls[0].opt.headers["Idempotency-Key"],"wefix-customer-"+id);
  assert.equal(calls[1].opt.headers["Idempotency-Key"],calls[0].opt.headers["Idempotency-Key"]);
  assert.equal(calls[0].opt.body.get("metadata[wefix_customer_ref]"),id);
  assert.equal(calls[2].opt.body.get("customer"),customer.id);
  assert.equal(calls[2].opt.body.has("customer_email"),false);
  assert.equal(paidSession({...p,stripe_customer_id:customer.id},{...s,customer:customer.id},items,"test"),true);
  assert.equal(paidSession({...p,stripe_customer_id:customer.id},{...s,customer:"cus_other"},items,"test"),false);
});
test("customer identity survives lost response and is reused for subsequent purchases",async()=>{
  const user={id:"customer",subject:"subject",email:p.email};
  let row={...p,user_id:user.id,package_id:"small",state:"pending",customer_identity_required:true,session_id:null,created_at:new Date().toISOString()};
  let mapping,creates=0,reads=0,checkoutCreates=0;
  const conn={query:async(sql)=>({rowCount:sql.includes("wefix_checkout_limits")?1:0}),release:()=>{}};
  const pool={connect:async()=>conn,query:async(sql,args)=>{
    if(sql.startsWith("INSERT INTO wefix_stripe_customers")){
      mapping??={user_id:args[0],subject:args[1],reference:args[4],email:args[5],created_at:new Date().toISOString(),customer_id:null};
      return {rowCount:1};
    }
    if(sql.startsWith("SELECT * FROM wefix_stripe_customers"))return {rows:[mapping]};
    if(sql.startsWith("UPDATE wefix_stripe_customers")){mapping.customer_id=args[4];return {rowCount:1};}
    if(sql.startsWith("UPDATE wefix_purchases SET session_create_started_at")){row.session_create_started_at=new Date();return {rowCount:1};}
    if(sql.startsWith("UPDATE wefix_purchases SET stripe_customer_id")){row.stripe_customer_id=args[1];return {rowCount:1};}
    if(sql.startsWith("SELECT * FROM wefix_purchases"))return {rows:[row]};
    if(sql.startsWith("UPDATE wefix_purchases SET session_id")){row.session_id=args[1];return {rowCount:1};}
    throw Error("Unexpected query: "+sql);
  }};
  let firstReference;
  const providerCustomer=()=>({id:"cus_example",livemode:false,metadata:{wefix_customer_ref:mapping.reference}});
  const stripe={account:async()=>{},price:async()=>{},
    createCustomer:async m=>{creates++;firstReference??=m.reference;assert.equal(m.reference,firstReference);if(creates===1)throw Error("lost");return providerCustomer();},
    customer:async()=>{reads++;return providerCustomer();},
    create:async purchase=>{checkoutCreates++;assert.equal(purchase.stripe_customer_id,"cus_example");return {...s,id:"cs_test_session"+checkoutCreates,client_reference_id:purchase.id,metadata:{wefix_purchase_id:purchase.id},customer:"cus_example",status:"open",payment_status:"unpaid",client_secret:"cs_test_example_secret_example"};}
  };
  const svc=purchases(pool,stripe,config,null,async()=>{},"https://wefix.pics");
  await assert.rejects(svc.start(user,"small",id));
  assert.equal(checkoutCreates,0);
  assert.equal((await svc.start(user,"small",id)).sessionId,"cs_test_session1");
  const next="efc9c010-99a2-4c09-9da2-160a49f409a1";
  row={...row,id:next,session_id:null,stripe_customer_id:null};
  assert.equal((await svc.start(user,"small",next)).sessionId,"cs_test_session2");
  assert.equal(creates,2);assert.equal(reads,1);
  // Receipt language follows the purchase page; a failed update never blocks checkout.
  const locales=[];
  stripe.setPreferredLocale=async(customer,locale)=>{locales.push([customer,locale]);if(locales.length===2)throw Error("down");};
  for(const [n,purchase] of [["3","5f0e6a3e-93a4-4b0e-9d8e-2a1a4c1f7b01"],["4","5f0e6a3e-93a4-4b0e-9d8e-2a1a4c1f7b02"]]){
    row={...row,id:purchase,session_id:null};
    assert.equal((await svc.start(user,"small",purchase,"es")).sessionId,"cs_test_session"+n);
  }
  assert.deepEqual(locales,[["cus_example","es"],["cus_example","es"]]);
});
