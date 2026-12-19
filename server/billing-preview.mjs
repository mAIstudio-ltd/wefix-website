// Shared website payment routes. Test payments never reach the remote ledger.
import express from "express";
import {createHash} from "node:crypto";
import {BillingMetrics,billingExposition} from "./billing-metrics.mjs";
import {fileURLToPath} from "node:url";
import {readFile} from "node:fs/promises";
import {paymentConfig,stripeClient,verifyEvent} from "./stripe.mjs";
import {purchases} from "./purchases.mjs";
import {accountHeader,accountSubnav,footer} from "./ui.mjs";
import {sandboxCredits} from "./sandbox-credit-ledger.mjs";
import {allocateCredits} from "./credit-allocation.mjs";
import {engine,engineConfigured} from "./engine.mjs";
import {requestLocale} from "./i18n.mjs";
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const fail=status=>Object.assign(new Error("Payment service unavailable"),{status});
export function billingCandidate(pool,origin,env=process.env,fetchImpl=fetch){
  const config=paymentConfig(env);
  // Sandbox checkout has no transport to the production credit ledger.
  if(config.mode!=="test")throw fail(503);
  const stripe=stripeClient(config,fetchImpl),metrics=new BillingMetrics();
  const service=purchases(pool,stripe,config,sandboxCredits(pool,config),
    async u=>{if(typeof u.id!=="string"||!u.id||typeof u.subject!=="string"||!u.subject)throw fail(403);},origin,(operation,outcome)=>metrics.observe(operation,outcome));
  return {config,service,metrics,exposition:()=>billingExposition(pool,config,metrics)};
}
export function websiteBilling(pool,origin,env=process.env,fetchImpl=fetch){
  const config=paymentConfig(env);
  if(config.mode==="test")return billingCandidate(pool,origin,env,fetchImpl);
  if(!engineConfigured(env)||! /^[!-~]{48,512}$/.test(env.MAI_WEFIX_CREDIT_SECRET||"")||env.MAI_WEFIX_CREDIT_SECRET===env.MAI_WEFIX_SERVICE_SECRET)throw fail(503);
  const stripe=stripeClient(config,fetchImpl),metrics=new BillingMetrics();
  const service=purchases(pool,stripe,config,p=>{if(p.stripe_mode!=="live"||p.stripe_account!==config.account)throw fail(503);return allocateCredits(p,env,fetchImpl);},async u=>{const profile=await engine("profile",u,{},env,fetchImpl);if(!Number.isSafeInteger(profile.credits))throw fail(503);},origin,(operation,outcome)=>metrics.observe(operation,outcome));
  return {config,service,metrics,exposition:()=>billingExposition(pool,config,metrics)};
}
export function registerBillingPreview(app,{user,sameOrigin,noStore,config,service,metrics=new BillingMetrics(),onWebhook=()=>{}}){
  if(!["test","live"].includes(config.mode))throw fail(503);
  const accountPage=(html,active)=>html.replace(/<header class="top">[\s\S]*?<\/header>/,accountHeader("account"))
    .replace("</head>",'<link rel="stylesheet" href="/css/account-nav.css"><script src="/js/auth.js" defer></script><script type="module" src="/js/account-ui.js"></script></head>')
    .replace("<h1 data-i18n=\"tool.top.a_4\">Account</h1>",m=>m+accountSubnav(active))
    .replace("<body>",'<body class="wefix-page-shell wefix-portal-shell">')
    .replace("</body>",footer+"</body>");
  const checkoutPage=async(_req,res)=>{
    noStore(res);
    // Scoped to the payment document; never relax the marketing/help CSP.
    res.set("Content-Security-Policy","default-src 'self'; script-src 'self' https://js.stripe.com https://*.js.stripe.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://js.stripe.com https://*.stripe.com https://stripe.com https://*.link.com; font-src 'self'; connect-src 'self' https://api.stripe.com https://r.stripe.com https://m.stripe.network https://link.com https://*.link.com; frame-src https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com https://link.com https://*.link.com; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'");
    const html=await readFile(fileURLToPath(new URL("./checkout.html",import.meta.url)),"utf8");
    res.type("html").send(accountPage(html,"buy"));
  };
  app.get("/billing/checkout",user,checkoutPage);
  app.get("/billing/return",user,checkoutPage);
  app.get("/billing/history",user,async(_req,res)=>{noStore(res);res.type("html").send(accountPage(await readFile(fileURLToPath(new URL("./purchase-history.html",import.meta.url)),"utf8"),"history"));});
  const json=express.json({limit:"4kb",strict:true});
  const route=(fn,operation)=>async(req,res)=>{
    noStore(res);
    try{const result=await fn(req);if(operation)metrics.observe(operation,"success");res.json(result);}catch(err){if(operation)metrics.observe(operation,"error");const status=[400,401,403,404,409,429].includes(err?.status)?err.status:503;if(status===429)res.set("Retry-After","60");res.status(status).json({error:status===404?"Purchase not found":status===409?"Purchase cannot be resumed. Check your purchase history.":"Payment request could not be completed."});}
  };
  const exact=(value,keys)=>value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).sort().join(",")===[...keys].sort().join(",");
  const requireJson=req=>{if(!req.is("application/json"))throw fail(400);};
  app.get("/api/billing/balance",user,route(req=>service.creditBalance(req.user)));
  app.get("/api/billing/payment-methods",user,route(req=>service.savedCards(req.user)));
  app.post("/api/billing/payment-methods/setup",sameOrigin,user,json,route(async req=>{
    requireJson(req);if(!exact(req.body,["attempt"]))throw fail(400);
    return service.beginCardSetup(req.user,req.body.attempt);
  }));
  app.post("/api/billing/payment-methods/confirm",sameOrigin,user,json,route(async req=>{
    requireJson(req);if(!exact(req.body,["setupIntentId"]))throw fail(400);
    return service.finishCardSetup(req.user,req.body.setupIntentId);
  }));
  app.post("/api/billing/payment-methods/change",sameOrigin,user,json,route(async req=>{
    requireJson(req);
    if(!exact(req.body,req.body?.operation==="edit"?["id","operation","expMonth","expYear"]:["id","operation"]))throw fail(400);
    return service.changeCard(req.user,req.body);
  }));
  // Stripe can append a client secret to its bank-authentication return URL.
  // Never render it or forward it in the redirect; verify the intent via POST.
  app.get("/billing/cards/return",(req,res)=>{
    noStore(res);
    const id=req.query.setup_intent;
    const valid=typeof id==="string"&&id.length<=255&&/^seti_[A-Za-z0-9]+$/.exec(id)?.[0]===id;
    res.redirect(303,"/app?"+(valid?"card_setup="+encodeURIComponent(id):"card_setup_error=1")+"#/account/cards");
  });
  app.get("/api/billing/packages",user,route(async req=>({mode:config.mode,account:config.account,ownerScope:createHash("sha256").update(JSON.stringify([req.user.id,req.user.subject,config.account,config.mode])).digest("hex"),packages:config.packages.map(p=>({id:p.id,credits:p.credits,amount:p.amount,currency:p.currency}))})));
  app.get("/api/billing/credit-history",user,route(async req=>{
    const params=new URL(req.originalUrl,"https://wefix.invalid").searchParams;
    if([...params.keys()].some(k=>!["cursor","pageSize"].includes(k))||params.getAll("cursor").length>1||params.getAll("pageSize").length>1||params.has("pageSize")&&params.get("pageSize")!=="10")throw fail(400);
    const cursor=params.get("cursor");
    if(cursor!==null&&(!uuid.test(cursor)||cursor==="00000000-0000-0000-0000-000000000000"))throw fail(400);
    return service.creditHistory(req.user,cursor,params.has("pageSize")?10:50);
  }));
  app.get("/api/billing/purchases",user,route(async req=>{
    const params=new URL(req.originalUrl,"https://wefix.invalid").searchParams;
    if([...params.keys()].some(k=>!["cursor","pageSize"].includes(k))||params.getAll("cursor").length>1||params.getAll("pageSize").length>1||params.has("pageSize")&&params.get("pageSize")!=="10")throw fail(400);
    const cursor=params.get("cursor");
    if(cursor!==null&&(!uuid.test(cursor)||cursor==="00000000-0000-0000-0000-000000000000"))throw fail(400);
    return {mode:config.mode,...await service.history(req.user,cursor,params.has("pageSize")?10:50)};
  }));
  app.get("/api/billing/outstanding",user,route(async req=>({purchase:await service.outstanding(req.user)})));
  app.post("/api/billing/purchases/:id/recover",sameOrigin,user,json,route(async req=>{
    requireJson(req);if(!exact(req.body,[]))throw fail(400);
    return service.recover(req.params.id,req.user);
  },"reconciliation"));
  app.post("/api/billing/purchases/:id/cancel",sameOrigin,user,json,route(async req=>{
    requireJson(req);if(!exact(req.body,[]))throw fail(400);
    return service.cancel(req.params.id,req.user);
  },"reconciliation"));
  app.get("/api/billing/purchases/:id",user,route(req=>service.status(req.params.id,req.user)));
  app.get("/api/billing/purchases/:id/receipt",user,async(req,res)=>{
    noStore(res);
    try{const receipt=await service.receipt(req.params.id,req.user);metrics.observe("receipt","success");res.redirect(303,receipt.url);}
    catch(err){metrics.observe("receipt","error");if(err?.status===429){res.set("Retry-After","60");return res.status(429).type("text").send("Too many payment requests. Return to purchase history and try again in a minute.");}res.status([404,409].includes(err?.status)?err.status:503).type("text").send("Receipt unavailable. Return to purchase history and try again.");}
  });
  app.post("/api/billing/purchases/:id/refresh",sameOrigin,user,json,route(async req=>{
    requireJson(req);if(!exact(req.body,[]))throw fail(400);
    return service.recover(req.params.id,req.user);
  }));
  app.post("/api/billing/checkout",sameOrigin,user,json,route(async req=>{
    requireJson(req);
    if(!exact(req.body,["packageId","purchaseId"])||typeof req.body.packageId!=="string"||
      !/^[a-z][a-z0-9_-]{0,39}$/.test(req.body.packageId)||typeof req.body.purchaseId!=="string"||
      !uuid.test(req.body.purchaseId)||req.body.purchaseId==="00000000-0000-0000-0000-000000000000")throw fail(400);
    return service.start(req.user,req.body.packageId,req.body.purchaseId,requestLocale(req));
  },"checkout"));
  app.post("/api/billing/return",sameOrigin,user,json,route(async req=>{
    requireJson(req);
    if(!exact(req.body,["sessionId"]))throw fail(400);
    return service.returnStatus(req.body.sessionId,req.user);
  },"reconciliation"));
  // Register before any application-wide JSON parser. Signature is checked
  // over the exact raw bytes; Stripe does not send browser cookies or Origin.
  app.post("/api/stripe/webhook",express.raw({type:"application/json",limit:"256kb",inflate:false}),async(req,res)=>{
    noStore(res);
    let event;
    try{event=verifyEvent(req.body,req.get("stripe-signature"),config.webhook);}catch{metrics.observe("webhook","error");return res.sendStatus(400);}
    try{const handled=await service.enqueueWebhook(event);if(handled)onWebhook();metrics.observe("webhook",handled?"success":"ignored");return res.json({received:true});}
    catch(err){metrics.observe("webhook","error");return res.sendStatus(err?.status===400?400:503);}
  });
}
