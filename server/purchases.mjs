// Account- and mode-scoped commerce service.
import {randomUUID,createHash} from "node:crypto";
import {paidSession} from "./stripe.mjs";
import {checkoutMatches,findUnboundCheckout} from "./checkout-recovery.mjs";
import {inspectPaymentRisk,holdPaymentRisk,riskReconciler} from "./payment-risk.mjs";
import {stripeEventInbox} from "./stripe-event-inbox.mjs";
import {resolveStripeCustomer} from "./customer-recovery.mjs";
const error=(status)=>Object.assign(new Error("Purchase could not be completed"),{status});
export function purchases(pool,stripe,config,allocate,provision,origin,observe=()=>{}){
  const scope=[config.account,config.mode];
  const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  // One fixed-window budget shared by provider-facing browser operations.
  // The worker is independently bounded and never consumes customer budget.
  async function consumeBudget(executor,userId){
    const limit=await executor.query(`INSERT INTO wefix_checkout_limits(user_id,stripe_account,stripe_mode,window_start,attempts)
        VALUES($1,$2,$3,date_trunc('minute',now()),1)
        ON CONFLICT(user_id,stripe_account,stripe_mode) DO UPDATE SET
          attempts=CASE WHEN wefix_checkout_limits.window_start<=now()-interval '1 minute' THEN 1 ELSE wefix_checkout_limits.attempts+1 END,
          window_start=CASE WHEN wefix_checkout_limits.window_start<=now()-interval '1 minute' THEN date_trunc('minute',now()) ELSE wefix_checkout_limits.window_start END
        WHERE wefix_checkout_limits.window_start<=now()-interval '1 minute' OR wefix_checkout_limits.attempts<10
        RETURNING attempts`,[userId,...scope]);
    if(limit.rowCount!==1)throw error(429);
  }
  async function owned(id,user){
    if(typeof id!=="string"||!uuid.test(id))throw error(404);
    const p=(await pool.query("SELECT * FROM wefix_purchases WHERE id=$1 AND user_id=$2 AND subject=$3 AND stripe_account=$4 AND stripe_mode=$5",
      [id,user.id,user.subject,...scope])).rows[0];
    if(!p)throw error(404);
    return p;
  }
  async function discover(p){
    if(p.session_id||!p.stripe_customer_id||(p.session_tracking_required&&!p.session_create_started_at))return p;
    const session=await findUnboundCheckout(stripe,p,config.mode);
    if(!session)return p;
    const attached=(await pool.query("UPDATE wefix_purchases SET session_id=$2,updated_at=now() WHERE id=$1 AND stripe_account=$3 AND stripe_mode=$4 AND state='pending' AND (session_id IS NULL OR session_id=$2) RETURNING *",[p.id,session.id,...scope])).rows[0];
    if(attached)return attached;
    const current=(await pool.query("SELECT * FROM wefix_purchases WHERE id=$1 AND stripe_account=$2 AND stripe_mode=$3",[p.id,...scope])).rows[0];
    if(!current||current.session_id&&current.session_id!==session.id)throw error(409);
    return current;
  }
  async function customerFor(p,user){
    // Legacy purchases must retain the exact original Checkout Session
    // parameters, including when a provider create response was lost.
    if(!p.customer_identity_required)return p;
    if(p.stripe_customer_id)return p;
    if(p.session_id)throw error(409);
    const customer=await customerIdentity(user,p.email);
    const attached=await pool.query("UPDATE wefix_purchases SET stripe_customer_id=$2 WHERE id=$1 AND state='pending' AND customer_identity_required AND session_id IS NULL AND (stripe_customer_id IS NULL OR stripe_customer_id=$2)",[p.id,customer.id]);
    if(attached.rowCount!==1){
      const current=await owned(p.id,user);
      if(current.state!=="pending"||current.stripe_customer_id!==customer.id)throw error(409);
      return current;
    }
    return {...p,stripe_customer_id:customer.id};
  }
  async function customerIdentity(user,email){
    await pool.query(`INSERT INTO wefix_stripe_customers(user_id,subject,stripe_account,stripe_mode,reference,email)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id,stripe_account,stripe_mode) DO NOTHING`,
      [user.id,user.subject,...scope,randomUUID(),email]);
    const row=(await pool.query("SELECT * FROM wefix_stripe_customers WHERE user_id=$1 AND stripe_account=$2 AND stripe_mode=$3",[user.id,...scope])).rows[0];
    if(!row||row.subject!==user.subject)throw error(409);
    const customer=await resolveStripeCustomer(stripe,row,config.mode);
    const saved=await pool.query("UPDATE wefix_stripe_customers SET customer_id=$5 WHERE user_id=$1 AND subject=$2 AND stripe_account=$3 AND stripe_mode=$4 AND (customer_id IS NULL OR customer_id=$5)",[user.id,user.subject,...scope,customer.id]);
    if(saved.rowCount!==1)throw error(409);
    return customer;
  }
  const providerId=(id,prefix)=>typeof id==="string"&&id.length<=255&&new RegExp("^"+prefix+"_[A-Za-z0-9]+$").exec(id)?.[0]===id;
  function verifyCard(method,customer,id){
    const card=method?.card;
    if(!providerId(method?.id,"pm")||(id&&method.id!==id)||method.customer!==customer.id||method.livemode!==false||method.type!=="card"||
      !card||typeof card.brand!=="string"||! /^[a-z_]{1,24}$/.test(card.brand)||
      typeof card.last4!=="string"||! /^\d{4}$/.test(card.last4)||
      !Number.isInteger(card.exp_month)||card.exp_month<1||card.exp_month>12||
      !Number.isInteger(card.exp_year)||card.exp_year<2000||card.exp_year>9999)throw error(409);
    return {id:method.id,brand:card.brand,last4:card.last4,expMonth:card.exp_month,expYear:card.exp_year,
      isDefault:customer.invoice_settings?.default_payment_method===method.id};
  }
  async function cardCustomer(user,create=false){
    if(config.mode!=="test")throw error(404);
    if((await pool.query("SELECT 1 FROM wefix_account_deletions WHERE user_id=$1",[user.id])).rowCount)throw error(409);
    if(create){
      await consumeBudget(pool,user.id);await stripe.account();
      return customerIdentity(user,user.email);
    }
    const row=(await pool.query("SELECT * FROM wefix_stripe_customers WHERE user_id=$1 AND stripe_account=$2 AND stripe_mode=$3",[user.id,...scope])).rows[0];
    if(!row)return null;
    if(row.subject!==user.subject)throw error(409);
    if(!row.customer_id)return null;
    await consumeBudget(pool,user.id);await stripe.account();
    return resolveStripeCustomer(stripe,row,config.mode);
  }
  async function listCards(customer){
    if(!customer)return {cards:[]};
    const result=await stripe.cardMethods(customer.id);
    if(result?.object!=="list"||!Array.isArray(result.data)||result.data.length>100||result.has_more!==false)throw error(503);
    return {cards:result.data.map(method=>verifyCard(method,customer))};
  }
  async function savedCards(user){return listCards(await cardCustomer(user));}
  async function beginCardSetup(user,attempt){
    if(typeof attempt!=="string"||!uuid.test(attempt))throw error(400);
    const customer=await cardCustomer(user,true);
    const key="wefix-card-"+createHash("sha256").update(JSON.stringify([config.account,config.mode,customer.id,attempt])).digest("hex");
    const setup=await stripe.createCardSetup(customer.id,key);
    if(!providerId(setup?.id,"seti")||setup.customer!==customer.id||setup.livemode!==false||
      setup.usage!=="on_session"||setup.metadata?.wefix_card_setup!=="v1"||setup.status!=="requires_payment_method"||
      !Array.isArray(setup.payment_method_types)||setup.payment_method_types.length!==1||setup.payment_method_types[0]!=="card"||
      typeof setup.client_secret!=="string"||setup.client_secret.length>2048||!setup.client_secret.startsWith(setup.id+"_secret_")||
      ! /^[!-~]+$/.test(setup.client_secret.slice(setup.id.length+8)))throw error(503);
    return {setupIntentId:setup.id,clientSecret:setup.client_secret,publishableKey:config.publishable};
  }
  async function finishCardSetup(user,id){
    if(!providerId(id,"seti"))throw error(400);
    const customer=await cardCustomer(user);
    if(!customer)throw error(404);
    const setup=await stripe.cardSetup(id);
    if(setup?.id!==id||setup.customer!==customer.id||setup.livemode!==false||setup.status!=="succeeded"||
      setup.usage!=="on_session"||setup.metadata?.wefix_card_setup!=="v1"||!providerId(setup.payment_method,"pm"))throw error(409);
    const method=await stripe.cardMethod(setup.payment_method);
    verifyCard(method,customer,setup.payment_method);
    // The setup form explicitly consents to saving for future on-session
    // WeFix purchases. No off-session charge or subscription is created.
    if(method.allow_redisplay!=="always"){
      const updated=await stripe.updateCardMethod(method.id,{allow_redisplay:"always"});
      verifyCard(updated,customer,method.id);
      if(updated.allow_redisplay!=="always")throw error(503);
    }
    return listCards(customer);
  }
  async function changeCard(user,body){
    const {id,operation,expMonth,expYear}=body;
    if(!providerId(id,"pm")||!["default","remove","edit"].includes(operation))throw error(400);
    if(operation==="edit"){
      const now=new Date();
      if(!Number.isInteger(expMonth)||expMonth<1||expMonth>12||!Number.isInteger(expYear)||
        expYear<now.getUTCFullYear()||expYear>now.getUTCFullYear()+30||
        Date.UTC(expYear,expMonth,1)<=now.getTime())throw error(400);
    }
    const customer=await cardCustomer(user);
    if(!customer)throw error(404);
    const method=await stripe.cardMethod(id),summary=verifyCard(method,customer,id);
    if(operation==="remove"){
      const detached=await stripe.detachCard(id);
      if(detached?.id!==id||detached.customer!==null||detached.livemode!==false)throw error(503);
    }else if(operation==="edit"){
      const updated=verifyCard(await stripe.updateCardMethod(id,{"card[exp_month]":expMonth,"card[exp_year]":expYear}),customer,id);
      if(updated.expMonth!==expMonth||updated.expYear!==expYear)throw error(503);
    }else{
      if(Date.UTC(summary.expYear,summary.expMonth,1)<=Date.now())throw error(409);
      const updated=await stripe.defaultCard(customer.id,id);
      if(updated?.id!==customer.id||updated.livemode!==false||updated.invoice_settings?.default_payment_method!==id)throw error(503);
    }
    return listCards(await stripe.customer(customer.id).then(fresh=>{
      if(fresh?.id!==customer.id||fresh.livemode!==false||fresh.metadata?.wefix_customer_ref!==customer.metadata?.wefix_customer_ref)throw error(503);
      return fresh;
    }));
  }
  async function creditBalance(user){
    if(config.mode!=="test")return {mode:config.mode,credits:null};
    const result=await pool.query(`SELECT coalesce(sum(r.credits),0)::text AS credits
      FROM wefix_sandbox_credit_receipts r JOIN wefix_purchases p ON p.id=r.purchase_id
      WHERE r.user_id=$1 AND r.subject=$2 AND p.user_id=$1 AND p.subject=$2
        AND p.stripe_account=$3 AND p.stripe_mode=$4 AND p.state='fulfilled'`,[user.id,user.subject,...scope]);
    const credits=Number(result.rows[0]?.credits);
    if(!Number.isSafeInteger(credits)||credits<0)throw error(503);
    return {mode:config.mode,credits};
  }
  async function creditHistory(user,cursor=null,pageSize=50){
    if(![10,50].includes(pageSize))throw error(400);
    // UAT uses the same fulfilled-receipt predicate as the balance. Never
    // read sandbox receipts for live customers or infer job/refund activity.
    if(config.mode!=="test")return {mode:config.mode,available:false,items:[],nextCursor:null};
    if(cursor!==null){
      if(typeof cursor!=="string"||!uuid.test(cursor))throw error(400);
      const result=await pool.query(`SELECT r.purchase_id FROM wefix_sandbox_credit_receipts r JOIN wefix_purchases p ON p.id=r.purchase_id
        WHERE r.user_id=$1 AND r.subject=$2 AND p.user_id=$1 AND p.subject=$2
          AND p.stripe_account=$3 AND p.stripe_mode=$4 AND p.state='fulfilled' AND r.purchase_id=$5`,[user.id,user.subject,...scope,cursor]);
      if(result.rows.length!==1)throw error(404);
    }
    const result=await pool.query(`SELECT r.purchase_id AS id,r.created_at,r.credits
      FROM wefix_sandbox_credit_receipts r JOIN wefix_purchases p ON p.id=r.purchase_id
      WHERE r.user_id=$1 AND r.subject=$2 AND p.user_id=$1 AND p.subject=$2
        AND p.stripe_account=$3 AND p.stripe_mode=$4 AND p.state='fulfilled'
        AND ($5::uuid IS NULL OR (r.created_at,r.purchase_id)<(
          SELECT created_at,purchase_id FROM wefix_sandbox_credit_receipts
          WHERE purchase_id=$5 AND user_id=$1 AND subject=$2
        ))
      ORDER BY r.created_at DESC,r.purchase_id DESC LIMIT ${pageSize+1}`,[user.id,user.subject,...scope,cursor]);
    const items=result.rows.slice(0,pageSize).map(r=>{
      if(!uuid.test(r.id)||!Number.isSafeInteger(r.credits)||r.credits<1)throw error(503);
      return {id:r.id,date:new Date(r.created_at).toISOString(),credits:r.credits,kind:"purchase"};
    });
    return {mode:config.mode,available:true,items,nextCursor:result.rows.length>pageSize?items.at(-1).id:null};
  }
  async function start(user,packageId,id,locale){
    if(typeof id!=="string"||!uuid.test(id))throw error(400);
    const pkg=config.packages.find(p=>p.id===packageId);if(!pkg)throw error(400);
    const conn=await pool.connect();
    try{
      await conn.query("BEGIN");
      await conn.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["wefix-account:"+user.id]);
      if((await conn.query("SELECT 1 FROM wefix_account_deletions WHERE user_id=$1",[user.id])).rowCount)throw error(409);
      if((await conn.query("SELECT 1 FROM wefix_purchases WHERE user_id=$1 AND stripe_account=$2 AND stripe_mode=$3 AND state IN (\'pending\',\'paid\') AND id<>$4 LIMIT 1",[user.id,...scope,id])).rowCount)throw error(409);
      await consumeBudget(conn,user.id);
      await conn.query("INSERT INTO wefix_purchases(id,user_id,subject,email,package_id,price_id,credits,amount,currency,stripe_account,stripe_mode,customer_identity_required,session_tracking_required,save_payment_method) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true,true,($11='test')) ON CONFLICT(id) DO NOTHING",
      [id,user.id,user.subject,user.email,pkg.id,pkg.price,pkg.credits,pkg.amount,pkg.currency,...scope]);
      await conn.query("COMMIT");
    }catch(err){await conn.query("ROLLBACK");throw err;}finally{conn.release();}
    let p=await owned(id,user);
    if(p.package_id!==pkg.id||p.price_id!==pkg.price||p.amount!==pkg.amount||p.currency!==pkg.currency||p.credits!==pkg.credits||p.state!=="pending")throw error(409);
    await stripe.account();await stripe.price(pkg);
    await provision(user);
    // Never reissue a lost create request beyond Stripe's idempotency window.
    if(!p.session_id&&Date.now()-new Date(p.created_at).getTime()>23*3600000)throw error(409);
    p=await customerFor(p,user);
    if(!p.session_id){
      // Persist the remote-create boundary before Stripe I/O. A cancellation
      // may safely release a new reservation only if this marker is absent.
      const marked=await pool.query("UPDATE wefix_purchases SET session_create_started_at=coalesce(session_create_started_at,now()) WHERE id=$1 AND stripe_account=$2 AND stripe_mode=$3 AND state='pending' AND session_id IS NULL AND created_at>now()-interval '23 hours'",[p.id,...scope]);
      if(marked.rowCount!==1){
        p=await owned(id,user);
        if(p.state!=="pending"||!p.session_id)throw error(409);
      }
    }
    // Stripe emails the receipt in the customer's preferred language, so
    // match it to the page the purchase started from. Best effort only.
    if(!p.session_id&&p.stripe_customer_id&&locale&&stripe.setPreferredLocale)
      await Promise.resolve().then(()=>stripe.setPreferredLocale(p.stripe_customer_id,locale)).catch(()=>{});
    const s=p.session_id?await stripe.session(p.session_id):await stripe.create(p,origin);
    if(!checkoutMatches(p,s,config.mode)||s.payment_status!=="unpaid"||
      s.status!=="open"||typeof s.client_secret!=="string")throw error(409);
    const updated=await pool.query("UPDATE wefix_purchases SET session_id=$2,updated_at=now() WHERE id=$1 AND state='pending' AND (session_id IS NULL OR session_id=$2)",[p.id,s.id]);
    if(updated.rowCount!==1)throw error(409);
    return {id:p.id,sessionId:s.id,clientSecret:s.client_secret,publishableKey:config.publishable,amount:p.amount,currency:p.currency,credits:p.credits};
  }
  async function reconcile(sessionId,owner=null,expectedId=null){
    if(typeof sessionId!=="string"||!/^cs_(test|live)_[A-Za-z0-9]+$/.test(sessionId))throw error(400);
    await stripe.account();
    const s=await stripe.session(sessionId);
    const id=s.metadata?.wefix_purchase_id;
    if(typeof id!=="string"||!uuid.test(id))return false;
    if(expectedId!==null&&id!==expectedId)throw error(409);
    const p=(await pool.query("SELECT * FROM wefix_purchases WHERE id=$1 AND stripe_account=$2 AND stripe_mode=$3",[id,...scope])).rows[0];
    if(!p)return false;
    if(owner&&(p.user_id!==owner.id||p.subject!==owner.subject))throw error(404);
    if(s.id!==sessionId||p.session_id&&p.session_id!==sessionId)throw error(409);
    if(s.status==="expired"&&s.payment_status==="unpaid"){
      if(!checkoutMatches(p,s,config.mode))throw error(409);
      // Signed expiry can arrive after Stripe creation succeeded but before
      // our original request managed to persist the Session ID.
      await pool.query("UPDATE wefix_purchases SET state='expired',session_id=$2,updated_at=now() WHERE id=$1 AND state='pending' AND (session_id IS NULL OR session_id=$2)",[p.id,sessionId]);
      return false;
    }
    if(s.status==="complete"&&s.payment_status==="unpaid"){
      // A delayed method (e.g. a bank redirect still settling) completes the
      // Session before funds arrive. Keep it pending while it processes; close
      // it only once Stripe reports the attempt failed, so no credits are
      // granted and the customer can buy again.
      if(!checkoutMatches(p,s,config.mode)||typeof s.payment_intent!=="string"||!/^pi_[A-Za-z0-9]+$/.test(s.payment_intent))return false;
      const intent=await stripe.paymentIntent(s.payment_intent);
      if(intent?.id!==s.payment_intent||intent.metadata?.wefix_purchase_id!==p.id||
        !["requires_payment_method","canceled"].includes(intent.status))return false;
      await pool.query("UPDATE wefix_purchases SET state='expired',session_id=$2,updated_at=now() WHERE id=$1 AND state='pending' AND (session_id IS NULL OR session_id=$2)",[p.id,sessionId]);
      return false;
    }
    if(s.status!=="complete"||s.payment_status!=="paid")return false;
    const items=await stripe.items(sessionId);
    if(!paidSession({...p,session_id:sessionId},s,items,config.mode))throw error(409);
    const r=await pool.query("UPDATE wefix_purchases SET session_id=$2,payment_intent=$3,state='paid',paid_verified_at=coalesce(paid_verified_at,now()),updated_at=now(),next_attempt_at=now() WHERE id=$1 AND state='pending' AND (session_id IS NULL OR session_id=$2)",[p.id,sessionId,s.payment_intent]);
    return r.rowCount===1||["paid","fulfilled","review"].includes(p.state);
  }
  function publicPurchase(p){
    return {id:p.id,packageId:p.package_id,credits:p.credits,amount:p.amount,currency:p.currency,state:p.state,createdAt:p.created_at};
  }
  async function status(id,user){
    const p=await owned(id,user);
    return publicPurchase(p);
  }
  async function returnStatus(sessionId,user){
    if(typeof sessionId!=="string"||!/^cs_(test|live)_[A-Za-z0-9]+$/.test(sessionId)||sessionId.length>255)throw error(404);
    // Resolve ownership before making any provider request. A foreign or
    // unknown session must never become an oracle or trigger reconciliation.
    const p=(await pool.query("SELECT * FROM wefix_purchases WHERE session_id=$1 AND user_id=$2 AND subject=$3 AND stripe_account=$4 AND stripe_mode=$5",
      [sessionId,user.id,user.subject,...scope])).rows[0];
    if(!p)throw error(404);
    await consumeBudget(pool,user.id);
    await reconcile(sessionId,user);
    return status(p.id,user);
  }
  async function outstanding(user){
    const p=(await pool.query("SELECT * FROM wefix_purchases WHERE user_id=$1 AND subject=$2 AND stripe_account=$3 AND stripe_mode=$4 AND state IN ('pending','paid') ORDER BY created_at DESC LIMIT 1",[user.id,user.subject,...scope])).rows[0];
    if(!p)return null;
    return publicPurchase(p);
  }
  async function recover(id,user){
    let p=await owned(id,user);
    const result=(row,resumable=false,cancellable=false)=>({...publicPurchase(row),resumable,cancellable});
    if(p.state!=="pending")return result(p);
    if(p.session_id||(p.stripe_customer_id&&(!p.session_tracking_required||p.session_create_started_at)))await consumeBudget(pool,user.id);
    if(!p.session_id)p=await discover(p);
    if(p.state!=="pending")return result(p);
    if(!p.session_id){
      const neverStarted=p.session_tracking_required===true&&!p.session_create_started_at;
      return result(p,Date.now()-new Date(p.created_at).getTime()<23*3600000,neverStarted);
    }
    await reconcile(p.session_id,user,p.id);
    const current=await owned(id,user);
    if(current.state!=="pending")return result(current);
    const s=await stripe.session(current.session_id);
    const open=checkoutMatches(current,s,config.mode)&&s.status==="open"&&s.payment_status==="unpaid";
    return result(current,open&&typeof s.client_secret==="string",open);
  }
  async function cancel(id,user){
    let p=await owned(id,user);
    if(p.state!=="pending")return publicPurchase(p);
    if(!p.session_id&&p.session_tracking_required===true&&!p.session_create_started_at){
      // Atomic against start's marker: no remote Session creation could have
      // begun if this transition succeeds. Legacy rows cannot use this path.
      const closed=await pool.query("UPDATE wefix_purchases SET state='expired',updated_at=now() WHERE id=$1 AND stripe_account=$2 AND stripe_mode=$3 AND state='pending' AND session_tracking_required AND session_id IS NULL AND session_create_started_at IS NULL",[p.id,...scope]);
      p=await owned(id,user);
      if(closed.rowCount===1||p.state!=="pending")return publicPurchase(p);
    }
    if(p.session_id||(p.stripe_customer_id&&(!p.session_tracking_required||p.session_create_started_at)))await consumeBudget(pool,user.id);
    if(!p.session_id)p=await discover(p);
    if(p.state!=="pending")return publicPurchase(p);
    if(!p.session_id)throw error(409);
    await stripe.account();
    const s=await stripe.session(p.session_id);
    if(!checkoutMatches(p,s,config.mode))throw error(409);
    if(s.status==="open"&&s.payment_status==="unpaid"){
      // Stripe owns the race against an in-flight payment. A lost response
      // or rejected expiry is resolved by re-reading the authoritative state.
      try{await stripe.expire(s.id,p.id);}catch{}
    }
    await reconcile(p.session_id,user,p.id);
    const current=await owned(id,user);
    if(current.state==="pending")throw error(409);
    return publicPurchase(current);
  }
  async function history(user,cursor=null,pageSize=50){
    if(![10,50].includes(pageSize))throw error(400);
    if(cursor!==null){
      // A cursor is a purchase UUID, not a browser-supplied timestamp.
      // Resolve ownership before paging and retain PostgreSQL microseconds.
      const row=await owned(cursor,user);
      if(!row.payment_intent||!["paid","fulfilled","review"].includes(row.state))throw error(404);
    }
    const result=await pool.query(`SELECT * FROM wefix_purchases
      WHERE user_id=$1 AND subject=$2 AND stripe_account=$3 AND stripe_mode=$4
        AND payment_intent IS NOT NULL AND state IN ('paid','fulfilled','review')
        AND ($5::uuid IS NULL OR (created_at,id)<(
          SELECT created_at,id FROM wefix_purchases
          WHERE id=$5 AND user_id=$1 AND subject=$2 AND stripe_account=$3 AND stripe_mode=$4
        ))
      ORDER BY created_at DESC,id DESC LIMIT ${pageSize+1}`,[user.id,user.subject,...scope,cursor]);
    const rows=result.rows.slice(0,pageSize);
    return {items:rows.map(publicPurchase),nextCursor:result.rows.length>pageSize?rows.at(-1).id:null};
  }
  async function receipt(id,user){
    const p=await owned(id,user);
    if(!["paid","fulfilled"].includes(p.state)||!/^pi_[A-Za-z0-9]+$/.test(p.payment_intent||""))throw error(404);
    await consumeBudget(pool,user.id);
    await stripe.account();
    const intent=await stripe.paymentIntent(p.payment_intent),charge=intent?.latest_charge;
    if(intent?.id!==p.payment_intent||intent.status!=="succeeded"||intent.livemode!==(config.mode==="live")||
      intent.metadata?.wefix_purchase_id!==p.id||intent.amount_received!==p.amount||intent.currency!==p.currency||
      (p.stripe_customer_id&&intent.customer!==p.stripe_customer_id)||
      !charge||typeof charge.id!=="string"||charge.id.length>255||!/^ch_[A-Za-z0-9]+$/.test(charge.id)||
      (p.stripe_customer_id&&charge.customer!=null&&charge.customer!==p.stripe_customer_id)||charge.payment_intent!==p.payment_intent||charge.paid!==true||charge.status!=="succeeded"||
      charge.amount!==p.amount||charge.currency!==p.currency||charge.livemode!==(config.mode==="live"))throw error(409);
    let url;
    try{url=new URL(charge.receipt_url);}catch{throw error(404);}
    if(url.origin!=="https://pay.stripe.com"||url.username||url.password||!url.pathname.startsWith("/receipts/")||url.href.length>4096)throw error(404);
    return {url:url.href};
  }
  async function riskEvent(event){
    const object=event.data.object,refundType=event.type.startsWith("refund.");
    const valid=(v,prefix)=>typeof v==="string"&&v.length<=255&&new RegExp("^"+prefix+"_[A-Za-z0-9]+$").exec(v)?.[0]===v;
    let chargeId=event.type==="charge.refunded"?object.id:object.charge??null;
    let intentId=object.payment_intent??null,refund=null;
    if((chargeId===null?!refundType:!valid(chargeId,"ch"))||(intentId!==null&&!valid(intentId,"pi")))throw error(400);
    await stripe.account();
    if(refundType&&chargeId===null){
      // A Refund can lack a Charge and/or PaymentIntent in its signed
      // snapshot. Re-read that exact Refund; never guess a link from email.
      if(!valid(object.id,"re"))throw error(400);
      refund=await stripe.refund(object.id);
      if(refund?.id!==object.id||
        (refund.charge!==null&&!valid(refund.charge,"ch"))||
        (refund.payment_intent!==null&&!valid(refund.payment_intent,"pi"))||
        (intentId!==null&&refund.payment_intent!==intentId))throw error(409);
      chargeId=refund.charge;intentId=refund.payment_intent;
      if(chargeId===null&&intentId===null)return false;
    }
    if(intentId===null){
      if(!valid(chargeId,"ch"))throw error(409);
      const source=await stripe.charge(chargeId);
      if(source?.id!==chargeId||source.livemode!==(config.mode==="live"))throw error(409);
      if(source.payment_intent===null)return false;
      intentId=source.payment_intent;
    }
    if(!valid(intentId,"pi"))throw error(409);
    const intent=await stripe.paymentIntent(intentId),charge=intent?.latest_charge;
    const id=intent?.metadata?.wefix_purchase_id;
    if(typeof id!=="string"||!uuid.test(id))return false;
    const p=(await pool.query("SELECT * FROM wefix_purchases WHERE id=$1 AND stripe_account=$2 AND stripe_mode=$3",[id,...scope])).rows[0];
    if(!p)return false;
    if(intent.id!==intentId||intent.livemode!==(config.mode==="live")||intent.status!=="succeeded"||
      intent.amount_received!==p.amount||intent.currency!==p.currency||(p.payment_intent&&p.payment_intent!==intentId)||
      (p.stripe_customer_id&&intent.customer!==p.stripe_customer_id)||
      !charge||charge.payment_intent!==intentId||charge.livemode!==(config.mode==="live")||charge.paid!==true||charge.status!=="succeeded"||
      charge.amount!==p.amount||charge.currency!==p.currency||
      !Number.isSafeInteger(charge.amount_refunded)||charge.amount_refunded<0||charge.amount_refunded>p.amount||
      typeof charge.disputed!=="boolean")throw error(409);
    if(!valid(charge.id,"ch")||(chargeId!==null&&charge.id!==chargeId)||
      (refund&&(refund.currency!==p.currency||!Number.isSafeInteger(refund.amount)||refund.amount<=0||refund.amount>p.amount)))throw error(409);
    // Keep an append-only, minimal receipt; do not retain raw event bodies,
    // refund reasons, customer data or evidence submitted to Stripe.
    // Even a closed dispute or failed refund stays on review until an
    // approved policy explicitly releases it. No automatic credit reversal.
    await pool.query(`WITH recorded AS (
      INSERT INTO wefix_payment_risk_events(stripe_account,stripe_mode,event_id,purchase_id,payment_intent,event_type,refund_minor,disputed)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING purchase_id
    ) UPDATE wefix_purchases SET state='review',payment_intent=$5,updated_at=now()
      WHERE id IN (SELECT purchase_id FROM recorded) AND state IN ('pending','paid','fulfilled','review')
      AND (payment_intent IS NULL OR payment_intent=$5)`,
      [...scope,event.id,p.id,intentId,event.type,charge.amount_refunded,charge.disputed]);
    return true;
  }
  async function webhook(event){
    if(event.livemode!==(config.mode==="live")||(event.account&&event.account!==config.account))throw error(400);
    if(["charge.refunded","refund.created","refund.updated","refund.failed","charge.dispute.created","charge.dispute.updated","charge.dispute.closed","charge.dispute.funds_withdrawn","charge.dispute.funds_reinstated"].includes(event.type))return riskEvent(event);
    if(!["checkout.session.completed","checkout.session.async_payment_succeeded","checkout.session.expired"].includes(event.type))return false;
    return reconcile(event.data.object.id);
  }
  async function reconcilePendingOne(){
    // Never create a checkout in the background. Discover only existing
    // provider Sessions for an attached Customer when creation may have begun.
    const p=(await pool.query(`WITH candidate AS (
      SELECT id FROM wefix_purchases WHERE state='pending'
        AND (session_id IS NOT NULL OR (stripe_customer_id IS NOT NULL AND (NOT session_tracking_required OR session_create_started_at IS NOT NULL)))
        AND stripe_account=$1 AND stripe_mode=$2 AND reconcile_after<=now()
      ORDER BY reconcile_after,id FOR UPDATE SKIP LOCKED LIMIT 1
    ) UPDATE wefix_purchases p SET reconcile_after=now()+interval '3 minutes',reconcile_attempts=reconcile_attempts+1
      FROM candidate WHERE p.id=candidate.id RETURNING p.*`,scope)).rows[0];
    if(!p)return false;
    try{
      const current=p.session_id?p:await discover(p);
      if(current.state==="pending"&&current.session_id)await reconcile(current.session_id,null,p.id);
      observe("reconciliation","success");
      await pool.query("UPDATE wefix_purchases SET reconcile_after=now()+CASE WHEN session_id IS NULL THEN interval '15 minutes' ELSE interval '2 minutes' END WHERE id=$1 AND state='pending' AND reconcile_attempts=$2",[p.id,p.reconcile_attempts]);
    }catch{
      observe("reconciliation","retry");
      await pool.query("UPDATE wefix_purchases SET reconcile_after=now()+interval '5 minutes' WHERE id=$1 AND state='pending' AND reconcile_attempts=$2",[p.id,p.reconcile_attempts]);
    }
    return true;
  }
  async function retryOne(){
    // Durable lease; a crash or expired lease can cause another delivery, but
    // mAIstudio's purchase UUID makes the grant exactly-once.
    const p=(await pool.query(`WITH candidate AS (
      SELECT id FROM wefix_purchases WHERE state='paid' AND stripe_account=$1 AND stripe_mode=$2 AND next_attempt_at<=now()
      ORDER BY next_attempt_at FOR UPDATE SKIP LOCKED LIMIT 1
    ) UPDATE wefix_purchases p SET next_attempt_at=now()+interval '2 minutes',attempts=attempts+1
      FROM candidate WHERE p.id=candidate.id RETURNING p.*`,scope)).rows[0];
    if(!p)return false;
    try{
      // Re-read the provider's current charge before dispatching an allocation.
      // A refund/dispute can still race the remote call: do not claim atomic
      // exclusion across Stripe and mAIstudio; retain review for reconciliation.
      const evidence=await inspectPaymentRisk(stripe,config,p);
      if(evidence.refundSeen||evidence.disputeSeen){
        if(await holdPaymentRisk(pool,p,config,evidence,"fulfilment"))observe("fulfilment","review");
        return true;
      }
      const current=await pool.query("SELECT 1 FROM wefix_purchases WHERE id=$1 AND state='paid' AND attempts=$2",[p.id,p.attempts]);
      if(current.rowCount!==1)return true;
      const state=await allocate(p);
      if(!["granted","reversed"].includes(state))throw new Error("Unexpected receipt");
      const updated=await pool.query("UPDATE wefix_purchases SET state=$2,updated_at=now(),risk_checked_at=now(),risk_check_after=now()+interval '1 day' WHERE id=$1 AND state='paid' AND attempts=$3",[p.id,state==="granted"?"fulfilled":"review",p.attempts]);
      if(updated.rowCount===1)observe("fulfilment",state==="granted"?"success":"review");
    }catch{
      observe("fulfilment","retry");
      await pool.query("UPDATE wefix_purchases SET next_attempt_at=now()+interval '5 minutes',updated_at=now() WHERE id=$1 AND state='paid' AND attempts=$2",[p.id,p.attempts]);
    }
    return true;
  }
  const inbox=stripeEventInbox(pool,config,webhook,observe);
  return {start,owned,status,returnStatus,outstanding,recover,cancel,history,receipt,creditBalance,creditHistory,savedCards,beginCardSetup,finishCardSetup,changeCard,reconcile,webhook,enqueueWebhook:inbox.enqueue,reconcileWebhookOne:inbox.retryOne,reconcilePendingOne,retryOne,reconcileRiskOne:riskReconciler(pool,stripe,config,observe),newPurchaseId:randomUUID};
}
