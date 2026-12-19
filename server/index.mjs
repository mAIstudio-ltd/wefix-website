import express from "express";
import {toNodeHandler,fromNodeHeaders} from "better-auth/node";
import {createHmac,timingSafeEqual,randomUUID} from "node:crypto";
import {fileURLToPath} from "node:url";
import path from "node:path";
import {readFile} from "node:fs/promises";
import {analyticsPage,websiteCsp,renderAnalytics} from "./analytics.mjs";
import {auth,pool,identity,nativeEmailEnabled,enabledProviders,sessionStart} from "./auth.mjs";
import {productMetrics} from "./product-metrics.mjs";
import {origin,required,releaseIdentity,validateReleaseIdentity,isProduction} from "./config.mjs";
validateReleaseIdentity();
import {getHelp,cachedHelp,markdown} from "./help.mjs";
import {rankSearch,searchTerms} from "../js/help-search.js";
import {guides,guideTitle,guideArticles,relatedArticles,articleLinks,suggestedGuides,ticketSuggestions} from "./guidance.mjs";
import {SupportClient,topics,admitted} from "./support.mjs";
import {validSupportReference,ticketPath,ticketSignInPath,ticketMessage} from "./support-reference.mjs";
import {Unavailable,NotFound,validId,slugOK} from "./provider.mjs";
import {esc,page,signIn,contactNote,publicHelpPage,photoToolPreview,accountDeletedPage,supportForm as renderSupportForm,newTicketForm} from "./ui.mjs";
import {requestDeletion,advanceDeletions} from "./account-deletion.mjs";
import {sendDeletionNotice} from "./transactional-email.mjs";
import {registerSesEvents,validTopicArn} from "./email-suppression.mjs";
import {engineConfigured} from "./engine.mjs";
import {erasureConfigured,eraseRemote} from "./account-erasure.mjs";
import {Telemetry,authorized,logsConfigured} from "./telemetry.mjs";
import {isIndexableOrigin,isDraftLegalHtml,robotsTxt,sitemapXml,headMeta,breadcrumbs,articleLd} from "./seo.mjs";
import {websiteBilling,registerBillingPreview} from "./billing-preview.mjs";
import {billingWorker} from "./billing-worker.mjs";
import {stripeClient} from "./stripe.mjs";
import {registerWaitlist} from "./waitlist.mjs";
import {DEFAULT_LOCALE,LOCALES,splitLocale,isLocalizedPath,localizedPath,localizeHtml,translatedPaths,withLocale,requestLocale,t} from "./i18n.mjs";
const billing=websiteBilling(pool,origin);
// Do not accept checkout traffic until the configured account and Prices are verified.
const provider=stripeClient(billing.config);
await provider.account();
for(const pkg of billing.config.packages)await provider.price(pkg);
const worker=billingWorker({...billing,onError:()=>console.error(JSON.stringify({event:"billing_worker_error"}))});
const root=fileURLToPath(new URL("../",import.meta.url));
// Only the canonical production origin is indexable; other hosts are noindex.
const indexable=isIndexableOrigin(origin);
// Help Centre text is looked up per request so it follows the page language.
const helpDescription=()=>t("help.description");
// Legal pages stay noindex and out of the sitemap while they carry the draft banner.
const LEGAL_PAGES=["privacy.html","terms.html","cookies.html","acceptable-use.html"];
const draftLegal=new Set();
for(const file of LEGAL_PAGES)if(isDraftLegalHtml(await readFile(path.join(root,file),"utf8")))draftLegal.add(file);
const indexedLegalPages=LEGAL_PAGES.filter(file=>!draftLegal.has(file)).map(file=>"/"+file);
const legalRobots=(res,file)=>{if(draftLegal.has(file))res.set("X-Robots-Tag","noindex, follow");};
const app=express();app.disable("x-powered-by");
app.set("trust proxy",false);
const authHandler=toNodeHandler(auth);
const telemetry=new Telemetry();
// Languages: /es/... is served by the same routes as /... with Spanish text.
// Runs first so every later middleware and route sees the unprefixed path.
app.use((req,res,next)=>{
  const {locale,path:bare,bare:isBare}=splitLocale(req.path);
  const query=req.originalUrl.includes("?")?req.originalUrl.slice(req.originalUrl.indexOf("?")):"";
  if(locale!==DEFAULT_LOCALE&&(req.method==="GET"||req.method==="HEAD")){
    if(isBare)return res.redirect(301,"/"+locale+"/"+query);
    if(isLocalizedPath(bare))req.url=bare+query;
  }
  res.locals.locale=locale;
  const send=res.send.bind(res);
  res.send=body=>{
    const type=res.get("Content-Type");
    if(typeof body==="string"&&(!type||type.includes("html"))&&body.includes("</head>"))body=localizeHtml(body,locale,req.path);
    return send(body);
  };
  // Keep visitors in their language when a route redirects within the site.
  const redirect=res.redirect.bind(res);
  res.redirect=(...args)=>{
    const i=args.length-1;
    if(typeof args[i]==="string")args[i]=localizedPath(locale,args[i]);
    return redirect(...args);
  };
  withLocale(locale,next);
});
const routeGroup=p=>p.startsWith("/api/auth/")?"auth":p.startsWith("/help/conversations")?"support":p.startsWith("/help")?"help":(p.startsWith("/api/wefix/")||p.startsWith("/api/wefix-media/"))?"processing":p.startsWith("/api/waitlist")?"waitlist":p.startsWith("/app")?"app":"website";
app.use((req,res,next)=>{
  const started=performance.now(),group=routeGroup(req.path);
  const requestId=randomUUID();
  res.locals.requestId=requestId;
  res.set("X-Request-ID",requestId);
  const analytics=analyticsPage({production:isProduction,path:req.path,search:req.originalUrl.includes("?")?req.originalUrl.slice(req.originalUrl.indexOf("?")):""},req.headers.cookie);
  res.locals.analytics=analytics;
  if(analytics.preferences){
    res.set("Cache-Control","private, no-store");
    // Server-rendered pages get the same consent controls as the static pages.
    const send=res.send.bind(res);
    res.send=body=>{
      const type=res.get("Content-Type");
      if(typeof body==="string"&&(!type||type.includes("html"))&&body.includes("</body>")&&!body.includes('id="analytics-consent"'))
        body=renderAnalytics(body,analytics);
      return send(body);
    };
  }
  // Native support form POSTs need a real Origin header; no-referrer makes it null.
  // same-origin keeps cross-origin referrers suppressed without weakening CSRF checks.
  res.set({"X-Content-Type-Options":"nosniff","X-Frame-Options":"DENY","Referrer-Policy":group==="support"?"same-origin":"no-referrer","Permissions-Policy":"camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy":websiteCsp(req.path,analytics)});
  if(!indexable)res.set("X-Robots-Tag","noindex, nofollow");
  res.on("finish",()=>{
    if(req.method==="GET"&&res.statusCode===200)productMetrics.view(req.path,res.locals.locale,req.headers.cookie);
    if(req.path==="/metrics"||req.path.startsWith("/metrics/")||req.path==="/healthz"||req.path==="/readyz"||req.path.startsWith("/health/"))return;
    const line=telemetry.observe(group,res.statusCode,performance.now()-started,logsConfigured(),requestId);
    if(line)console.log(line);
  });
  next();
});
function noStore(res){res.set({"Cache-Control":"no-store","X-Robots-Tag":"noindex, nofollow"});}
const authRoutes=new Map([["/api/auth/sign-in/social","POST"],["/api/auth/sign-out","POST"],["/api/auth/error","GET"],
  ...enabledProviders.map(p=>["/api/auth/callback/"+p,"GET"])]);
// Apple returns the person with a cross-site form POST. Only its fixed fields
// are carried over to the normal GET callback, where the state check runs.
if(enabledProviders.includes("apple"))app.post("/api/auth/callback/apple",express.urlencoded({extended:false,limit:"16kb",parameterLimit:8}),(req,res)=>{
  noStore(res);
  const params=new URLSearchParams();
  for(const key of ["code","state","user","error"]){
    const value=req.body?.[key];
    if(typeof value==="string"&&value.length<=4096)params.set(key,value);
  }
  res.redirect(303,"/api/auth/callback/apple?"+params);
});
app.all("/api/auth/*splat",(req,res,next)=>{
  noStore(res);
  if(authRoutes.get(req.path)!==req.method)return res.sendStatus(404);
  if(req.method==="POST"&&req.get("origin")!==origin)return res.sendStatus(403);
  return withLocale(requestLocale(req),()=>authHandler(req,res));
});
// SES bounce and complaint events, delivered by SNS (docs/transactional-email.md).
const sesEventsTopic=process.env.SES_EVENTS_TOPIC_ARN?.trim();
if(sesEventsTopic){
  if(!validTopicArn(sesEventsTopic))throw new Error("Invalid SES_EVENTS_TOPIC_ARN");
  registerSesEvents(app,{express,pool,topicArn:sesEventsTopic});
}
app.use(express.urlencoded({extended:false,limit:"64kb",parameterLimit:16}));
if(nativeEmailEnabled){
  app.post("/api/email-signin/start",express.json({limit:"2kb"}),async(req,res)=>{
    noStore(res);
    if(req.get("origin")!==origin||!req.is("application/json"))return res.sendStatus(403);
    const email=req.body?.email;
    if(typeof email!=="string"||email.length>254||! /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))return res.sendStatus(400);
    try{await withLocale(requestLocale(req),()=>auth.api.signInMagicLink({headers:fromNodeHeaders(req.headers),body:{email:email.trim().toLowerCase(),callbackURL:"/app"}}));}catch{return res.status(503).json({error:"Unable to send sign-in link. Try again later."});}
    res.json({ok:true});
  });
  app.get("/sign-in/confirm",async(_req,res)=>{
    noStore(res);
    res.type("html").send(await readFile(path.join(root,"server","email-confirm.html"),"utf8"));
  });
  app.post("/api/email-signin/confirm",express.json({limit:"2kb"}),async(req,res)=>{
    noStore(res);
    if(req.get("origin")!==origin||!req.is("application/json"))return res.sendStatus(403);
    const token=req.body?.token;
    if(typeof token!=="string"||! /^[A-Za-z0-9_-]{43}$/.test(token))return res.sendStatus(400);
    try{
      const response=await auth.api.magicLinkVerify({headers:fromNodeHeaders(req.headers),query:{token},asResponse:true});
      if(!response.ok)return res.sendStatus(400);
      const cookies=response.headers.getSetCookie();
      if(!cookies.length)return res.sendStatus(400);
      res.setHeader("Set-Cookie",cookies);
      res.json({ok:true});
    }catch{return res.sendStatus(400);}
  });
}
// JSON is parsed only on the explicit API route, after session and origin checks.
async function user(req,res,next) {
  noStore(res);
  const u=await identity(req);
  if(!u) {
    if(req.path.startsWith("/api/"))return res.status(401).json({error:"Please sign in"});
    return res.redirect(303,req.path==="/app"?"/sign-in?next=app":req.path.startsWith("/billing/")?"/sign-in?next=billing":req.method==="GET"&&req.path==="/help/conversations/new"?ticketSignInPath(req.query.reference):"/sign-in?next=tickets");
  }
  req.user=u;next();
}
function sameOrigin(req,res,next){if(req.get("origin")!==origin)return res.sendStatus(403);next();}
registerBillingPreview(app,{...billing,user,sameOrigin,noStore,onWebhook:()=>worker.wake()});
// Public price list for the landing page, from WEFIX_CREDIT_PACKAGES (the same
// packages checkout sells). Stripe price IDs stay server-side.
const publicPackages=billing.config.packages.map(({id,credits,amount,currency})=>({id,credits,amount,currency})).sort((a,b)=>a.credits-b.credits);
app.get("/api/pricing",(_req,res)=>res.set("Cache-Control","public, max-age=300").json({packages:publicPackages}));
const csrf=u=>createHmac("sha256",required("BETTER_AUTH_SECRET")).update("wefix-support-csrf-v1:"+u.sessionId).digest("hex");
const safeEqual=(a,b)=>typeof a==="string"&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
function verifyForm(req,res,next){if(req.get("origin")!==origin||!safeEqual(req.body?.csrf,csrf(req.user)))return res.sendStatus(403);next();}
const nonce=()=>randomUUID();
const field=(v,min,max)=>typeof v==="string"&&v.trim().length>=min&&v.trim().length<=max&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v)?v.trim():null;
// Bounded in-process support mutation guard. Database-backed limits/receipts are a launch gate for multi-replica deployment.
const limits=new Map(),receipts=new Map(),busy=new Set();
const readLimits=new Map();let supportReads=0;
async function readSupport(req,fn){const now=Date.now();for(const [k,v] of readLimits)if(v.until<now)readLimits.delete(k);const id=req.user.id;const state=readLimits.get(id)||{count:0,until:now+600000};if(state.count>=60||readLimits.size>=2048||supportReads>=4)throw Object.assign(new Error(),{status:429});state.count++;readLimits.set(id,state);supportReads++;try{return await fn();}finally{supportReads--;}}
async function mutate(req,kind,fn) {
  const now=Date.now(),id=req.user.id,n=req.body.nonce;
  if(typeof n!=="string"||!/^[a-f0-9-]{36}$/.test(n))throw Object.assign(new Error(),{status:400});
  for(const [k,v] of receipts)if(v<now)receipts.delete(k);
  for(const [k,v] of limits)if(v.until<now)limits.delete(k);
  const key=id+":"+kind,receipt=id+":"+n;
  const state=limits.get(key)||{count:0,until:now+600000};
  if(busy.has(id)||busy.size>=4||receipts.has(receipt)||state.count>=(kind==="create"?3:10)||receipts.size>=8192||limits.size>=2048)throw Object.assign(new Error(),{status:429});
  state.count++;limits.set(key,state);receipts.set(receipt,now+600000);busy.add(id);
  try{return await fn();}finally{busy.delete(id);}
}
const hidden=u=>'<input type="hidden" name="csrf" value="'+csrf(u)+'"><input type="hidden" name="nonce" value="'+nonce()+'">';
// Ticket statuses arrive as English labels from support.mjs.
const STATUS_KEYS={"Resolved":"tickets.status.resolved","Waiting for you":"tickets.status.waitingForYou","Waiting for support":"tickets.status.waitingForSupport"};
const ticketStatus=status=>Object.hasOwn(STATUS_KEYS,status)?t(STATUS_KEYS[status]):status;
const ticketPage=(title,body)=>page(title,body+contactNote(),{privatePage:true,signedIn:true});
// Anonymous Help Centre remains available even if session verification fails.
async function sendHelp(req,res,title,body,meta={}){
  res.set("Cache-Control","private, no-store");
  res.vary("Cookie");
  let signedIn=false;
  try{signedIn=Boolean(await identity(req));}catch{/* Fail closed for support links. */}
  res.send(publicHelpPage(title,body,signedIn,headMeta({title:title+" | WeFix",indexable,...meta})));
}
const supportForm=(action,u,body)=>renderSupportForm(action,hidden(u),body);
const articleCard=a=>'<article class="app-panel"><h3><a href="/help/articles/'+esc(a.slug)+'">'+esc(a.title)+'</a></h3><p>'+esc(a.description)+'</p></article>';
function searchableCard(a,record,hidden){
  const attrs=Object.entries({slug:record.slug,title:record.title,category:record.category,
    description:record.description,body:record.body,position:record.position}).map(([key,value])=>' data-help-'+key+'="'+esc(value)+'"').join("");
  return '<article class="app-panel"'+attrs+(hidden?' hidden':'')+'><p class="eyebrow">'+esc(a.categoryName)+'</p><h3><a href="/help/articles/'+esc(a.slug)+'">'+esc(a.title)+'</a></h3><p>'+esc(a.description)+'</p></article>';
}
app.get("/help",async(req,res)=>{
  const data=await getHelp();const q=typeof req.query.q==="string"?req.query.q.trim().slice(0,100):"";
  const active=q.length>0, ranked=active?rankSearch(data.searchIndex,q):[];
  const bySlug=new Map(data.articles.map(a=>[a.slug,a]));
  const names=new Map(data.categories.map(c=>[c.slug,c.name]));
  const matched=new Set(ranked.map(r=>r.slug));
  const order=[...ranked,...data.searchIndex.filter(r=>!matched.has(r.slug))];
  const browse='<section id="help-browse"'+(active?' hidden':'')+'>'+suggestedGuides(data)+'<h2>'+t("help.browseByTopic")+'</h2><div class="help-grid">'+data.categories.map(c=>{
    const count=data.articles.filter(a=>a.category===c.slug).length;
    return '<article class="app-panel"><h3>'+(count?'<a href="/help/categories/'+esc(c.slug)+'">'+esc(c.name)+'</a>':esc(c.name))+'</h3><p>'+esc(c.description)+'</p><p>'+t(count===1?"help.articleCount":"help.articlesCount",{count})+'</p></article>';
  }).join("")+'</div>'+(!data.articles.length?'<p role="status">'+t("help.noArticles")+'</p>':'')+'</section>';
  const content='<form action="/help" method="get" class="search" id="help-search-form" role="search"><label for="q">'+t("help.searchLabel")+'</label><input id="q" name="q" type="search" value="'+esc(q)+'" maxlength="100" placeholder="'+esc(t("help.searchPlaceholder"))+'" autocomplete="off"><div class="help-search-actions"><button class="btn">'+t("help.search")+'</button><button type="button" class="link-button" id="help-clear" hidden>'+t("help.clear")+'</button><a href="/help">'+t("help.browseAll")+'</a></div></form>'+
    '<p id="help-result-count" role="status" aria-live="polite">'+(active?t(ranked.length===1?"help.oneFound":"help.manyFound",{count:ranked.length}):'')+'</p>'+
    '<p id="help-no-results"'+(!active||ranked.length?' hidden':'')+'>'+(searchTerms(q).length?t("help.noMatches"):t("help.enterTopic"))+'</p>'+
    '<section class="help-grid" id="help-results" aria-label="'+t("help.searchResults")+'"'+(!active?' hidden':'')+'>'+order.map(r=>{const a=bySlug.get(r.slug);return searchableCard({...a,categoryName:names.get(a.category)},r,!matched.has(r.slug));}).join("")+'</section>'+browse;
  // No-store for user-entered queries. The browser enhancement searches the
  // existing public cards locally; without JS the GET form still works.
  if(active)noStore(res);
  await sendHelp(req,res,t("nav.help"),'<h1>'+t("help.heading")+'</h1>'+content,active?{description:helpDescription()}:
    {description:helpDescription(),canonical:"/help",jsonLd:[breadcrumbs([[t("help.home"),"/"],[t("nav.help"),"/help"]])]});
});
app.get("/help/guides/:context",async(req,res)=>{
  const context=req.params.context;
  if(!Object.hasOwn(guides,context))throw new NotFound();
  const data=await getHelp(),guide=guides[context],articles=guideArticles(data,context);
  const title=guideTitle(context);
  await sendHelp(req,res,title,'<p><a href="/help">'+t("help.allTopics")+'</a></p><h1>'+esc(title)+'</h1>'+
    (articles.length?'<h2>'+t("help.suggested")+'</h2><div class="help-grid">'+articles.map(articleCard).join("")+'</div>':'<p role="status">'+t("help.noGuides")+'</p><p><a href="/help">'+t("help.browseAll")+'</a></p>'),
    {description:helpDescription()});
});
app.get("/help/categories/:slug",async(req,res)=>{
  if(!slugOK(req.params.slug))throw new NotFound();
  const data=await getHelp(),c=data.categories.find(c=>c.slug===req.params.slug);
  if(!c)throw new NotFound();
  await sendHelp(req,res,c.name,'<p><a href="/help">'+t("help.allCategories")+'</a></p><h1>'+esc(c.name)+'</h1><p>'+esc(c.description)+'</p>'+data.articles.filter(a=>a.category===c.slug).map(articleCard).join(""),
    {description:c.description||helpDescription(),canonical:"/help/categories/"+c.slug,
      jsonLd:[breadcrumbs([[t("help.home"),"/"],[t("nav.help"),"/help"],[c.name,"/help/categories/"+c.slug]])]});
});
app.get("/help/articles/:slug",async(req,res)=>{
  if(!slugOK(req.params.slug))throw new NotFound();
  const data=await getHelp(),a=data.articles.find(a=>a.slug===req.params.slug);
  if(!a)throw new NotFound();
  const related=relatedArticles(data,a);
  const category=data.categories.find(c=>c.slug===a.category);
  await sendHelp(req,res,a.title,'<p><a href="/help/categories/'+esc(a.category)+'">'+t("help.backToCategory")+'</a></p><article class="article"><h1>'+esc(a.title)+'</h1>'+markdown(a.content)+'</article>'+(related.length?'<section class="app-panel"><h2>'+t("help.related")+'</h2>'+articleLinks(related)+'</section>':''),
    {description:a.description||helpDescription(),canonical:"/help/articles/"+a.slug,jsonLd:[articleLd(a),
      breadcrumbs([[t("help.home"),"/"],[t("nav.help"),"/help"],...(category?[[category.name,"/help/categories/"+category.slug]]:[]),[a.title,"/help/articles/"+a.slug]])]});
});
app.get("/help/conversations",user,async(req,res)=>{
  const records=await readSupport(req,()=>new SupportClient().list(req.user));
  res.send(ticketPage(t("tickets.title"),'<h1>'+t("tickets.title")+'</h1><p>'+t("tickets.intro")+'</p><p><a class="btn" href="/help/conversations/new">'+t("tickets.new")+'</a></p>'+(records.map(r=>'<article class="app-panel"><h2><a href="/help/conversations/'+r.id+'">'+esc(r.subject)+'</a></h2><p>'+esc(ticketStatus(r.status))+'</p><p>'+esc(r.preview)+'</p></article>').join("")||"<p>"+t("tickets.none")+"</p>")));
});
app.get("/help/conversations/new",user,(req,res)=>{
  if(!admitted())throw new Unavailable();
  res.send(ticketPage(t("tickets.newTitle"),'<h1>'+t("tickets.contact")+'</h1><p>'+t("tickets.warning")+'</p>'+newTicketForm(req.query.reference,hidden(req.user),topics,ticketSuggestions(cachedHelp(),topics))));
});
app.post("/help/conversations/new",user,verifyForm,async(req,res)=>{
  const subject=field(req.body.subject,3,120),message=field(req.body.message,3,4000),topic=req.body.topic;
  if(!subject||!message||!Object.hasOwn(topics,topic))return res.status(400).send(ticketPage(t("tickets.checkTitle"),'<p>'+t("tickets.completeFields")+'</p><a href="/help/conversations/new">'+t("tickets.tryAgain")+'</a>'));
  const id=await mutate(req,"create",()=>new SupportClient().create(req.user,subject,topic,ticketMessage(message,req.query.reference)));
  res.redirect(303,"/help/conversations/"+id);
});
function ticketId(req){const raw=req.params.id;if(!/^\d{1,10}$/.test(raw)||!validId(Number(raw)))throw new NotFound();return Number(raw);}
app.get("/help/conversations/:id",user,async(req,res)=>{
  const id=ticketId(req),before=req.query.before===undefined?undefined:Number(req.query.before);
  const r=await readSupport(req,()=>new SupportClient().thread(req.user,id,before));
  const body='<p><a href="/help/conversations">'+t("tickets.back")+'</a></p><h1>'+esc(r.subject)+'</h1><p>'+esc(ticketStatus(r.status))+'</p>'+(r.older?'<p><a href="?before='+r.older+'">'+t("tickets.older")+'</a></p>':'')+(before?'<p><a href="/help/conversations/'+id+'">'+t("tickets.latest")+'</a></p>':'')+r.messages.map(m=>'<article class="app-panel"><strong>'+(m.author==="customer"?t("tickets.you"):t("tickets.support"))+'</strong><p class="message">'+esc(m.content)+'</p></article>').join("")+
    (r.resolved?"":supportForm("/help/conversations/"+id+"/reply",req.user,'<label for="message">'+t("tickets.reply")+'</label><textarea id="message" name="message" required maxlength="4000" rows="5"></textarea><button class="btn">'+t("tickets.sendReply")+'</button>'))+
    supportForm("/help/conversations/"+id+"/status",req.user,'<input type="hidden" name="status" value="'+(r.resolved?"open":"resolved")+'"><button class="btn quiet">'+t(r.resolved?"tickets.reopen":"tickets.resolve")+'</button>');
  res.send(ticketPage(r.subject,body));
});
app.post("/help/conversations/:id/reply",user,verifyForm,async(req,res)=>{
  const id=ticketId(req),message=field(req.body.message,1,4000);if(!message)return res.sendStatus(400);
  await mutate(req,"reply",()=>new SupportClient().reply(req.user,id,message));res.redirect(303,"/help/conversations/"+id);
});
app.post("/help/conversations/:id/status",user,verifyForm,async(req,res)=>{
  const id=ticketId(req);if(!["open","resolved"].includes(req.body.status))return res.sendStatus(400);
  await mutate(req,"status",()=>new SupportClient().status(req.user,id,req.body.status));res.redirect(303,"/help/conversations/"+id);
});
app.get("/sign-in",async(req,res)=>{
  noStore(res);
  const billingNext=req.query.next==="billing",upload=req.query.next==="app";
  const newTicket=req.query.next==="new-ticket",reference=validSupportReference(req.query.reference)?req.query.reference:"";
  if(await identity(req))return res.redirect(303,upload?"/app":billingNext?"/billing/checkout":newTicket?ticketPath(reference):"/help/conversations");
  const errors=[].concat(req.query.error??[]);
  if(errors.length)productMetrics.event("sign_in_failed");
  res.send(signIn(errors.length?(errors.includes("account_not_linked")?"notLinked":"failed"):false,billingNext,newTicket,reference,upload,enabledProviders));
});
// The native page is session-gated; the processing APIs remain unmounted.
app.get("/app",user,async(req,res)=>{
  if(billing.config.mode==="test")res.set("Content-Security-Policy",websiteCsp("/app",res.locals.analytics)
    .replace("script-src 'self'","script-src 'self' https://js.stripe.com https://*.js.stripe.com")
    .replace("img-src 'self'","img-src 'self' https://js.stripe.com https://*.stripe.com https://stripe.com https://*.link.com")
    .replace("connect-src 'self'","connect-src 'self' https://api.stripe.com https://r.stripe.com https://m.stripe.network https://link.com https://*.link.com")
    .replace("form-action","frame-src https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com https://link.com https://*.link.com; form-action"));
  const html=await readFile(path.join(root,"server","photo-tool.html"),"utf8");
  res.type("html").send(photoToolPreview(html,req.user,billing.config.mode,hidden(req.user)));
});
// Labels a consented sign_up or login analytics event (js/analytics-consent.js).
// Answers only "sign_up", "login" or null; never an identifier.
app.get("/api/analytics/session-start",user,async(req,res)=>{
  try{res.json({kind:await sessionStart(pool,req.user.sessionId)});}
  catch{res.status(503).json({kind:null});}
});
// Self-service account deletion (FIX-60). The request signs the customer out
// everywhere and blocks sign-in at once. Remote erasure on the processing
// service runs only once its dedicated erasure credential is configured.
app.post("/account/delete",user,verifyForm,async(req,res)=>{
  noStore(res);
  if(req.body?.confirm!=="yes")return res.redirect(303,"/app#/account/settings");
  try{
    const receipt=await requestDeletion(pool,req.user);
    console.log(JSON.stringify({event:"account_deletion_requested",state:receipt.state}));
    productMetrics.event("account_deletion_requested");
    void sendDeletionNotice(req.user.email,requestLocale(req));
  }catch{
    console.error(JSON.stringify({event:"account_deletion_request_error"}));
    return res.status(503).send(page(t("deletion.unavailableTitle"),"<h1>"+t("deletion.unavailableHeading")+"</h1><p>"+t("deletion.unavailableBody")+"</p>",{privatePage:true}));
  }
  res.redirect(303,"/account/deleted");
});
app.get("/account/deleted",(_req,res)=>{noStore(res);res.send(page(t("deletion.deletedTitle"),accountDeletedPage(),{privatePage:true}));});
// Runs the whole deletion pipeline every minute so a deleted customer can
// sign up again as soon as their data is gone. Without a connected
// processing service there is no remote data; with one, requests wait for
// its erasure credential.
{
  let deleting=false;
  const remote=!engineConfigured()?null:erasureConfigured()?r=>eraseRemote(r):undefined;
  const eraseSupport=admitted()?userId=>new SupportClient().eraseContact(userId):undefined;
  const tick=async()=>{
    if(deleting)return;deleting=true;
    try{await advanceDeletions(pool,{remote,eraseSupport});}
    catch{console.error(JSON.stringify({event:"account_deletion_worker_error"}));}
    finally{deleting=false;}
  };
  setInterval(tick,60000).unref();
}
registerWaitlist(app,{pool,origin,noStore,onJoined:()=>productMetrics.event("waitlist_joined"),onError:()=>console.error(JSON.stringify({event:"waitlist_store_error"}))});
app.use(["/api/wefix","/api/wefix-media","/api/waitlist"],(_req,res)=>{
  noStore(res);res.status(404).json({error:"Not found"});
});
// Local deployment readiness is independent of Chatwoot and remote telemetry.
// /readyz reports support configuration, not external photo-tool availability.
app.get("/health/live",(_req,res)=>res.json({status:"ok",...releaseIdentity}));
app.get("/health/ready",async(req,res)=>{
  noStore(res);
  try{
    await pool.query('SELECT 1 FROM "user" LIMIT 1');
    await pool.query('SELECT 1 FROM "session" LIMIT 1');
    await pool.query('SELECT 1 FROM "account" LIMIT 1');
    await pool.query('SELECT 1 FROM "verification" LIMIT 1');
  }catch{return res.status(503).json({status:"unavailable"});}
  const id=req.get("x-request-id");
  if(typeof id==="string"&&/^[A-Za-z0-9._:-]{8,128}$/.test(id)){
    console.log(JSON.stringify({schemaVersion:1,timestamp:new Date().toISOString(),level:"info",
      event:"health.ready",...releaseIdentity,environment:process.env.MAI_LOGS_ENVIRONMENT||"production",
      requestId:id,attributes:{status:"ok"}}));
  }
  res.json({status:"ok",...releaseIdentity});
});
app.get("/healthz",(_req,res)=>res.json({status:"ok",serviceName:"wefix-website"}));
app.get("/readyz",async(_req,res)=>{
  noStore(res);try{await pool.query('SELECT 1 FROM "user" LIMIT 1');await pool.query('SELECT 1 FROM "session" LIMIT 1');}
  catch{return res.status(503).json({status:"unavailable"});}
  const tickets=admitted();
  res.status(tickets?200:503).json({status:tickets?"ok":"incomplete",serviceName:"wefix-website",processing:"incumbent",tickets:tickets?"configured":"incomplete"});
});
app.get("/metrics",async(req,res)=>{
  noStore(res);
  if(!authorized(req,"MAI_METRICS_TOKEN")||req.url.includes("?"))return res.sendStatus(404);
  res.type("text/plain").send(telemetry.exposition()+productMetrics.exposition()+await billing.exposition());
});
app.post("/metrics/events",(req,res)=>{
  noStore(res);
  if(!authorized(req,"MAI_LOGS_TOKEN")||req.url.includes("?")||req.headers["transfer-encoding"]||
     ![undefined,"0"].includes(req.headers["content-length"]))return res.sendStatus(404);
  res.type("application/json").send(telemetry.drain());
});
for(const p of ["/assets","/css","/js"]) app.use(p,express.static(path.join(root,p.slice(1)),{dotfiles:"deny",index:false,redirect:false}));
app.get("/robots.txt",(_req,res)=>res.type("text/plain").set("Cache-Control","public, max-age=3600").send(robotsTxt(indexable)));
app.get("/sitemap.xml",async(_req,res)=>{
  let help=null;
  try{help=await getHelp();}catch(err){if(!(err instanceof Unavailable))throw err;}
  res.type("application/xml").set("Cache-Control","public, max-age=3600").send(sitemapXml(help,[...LOCALES.filter(code=>code!==DEFAULT_LOCALE).flatMap(code=>translatedPaths().map(p=>localizedPath(code,p))),...indexedLegalPages]));
});
// 404 pages are read rather than sent as files so they follow the page language.
const notFoundPage=()=>readFile(path.join(root,"404.html"),"utf8");
app.get("/404.html",async(_req,res)=>res.type("html").send(await notFoundPage()));
app.get(["/","/index.html","/privacy.html","/cookies.html","/terms.html","/acceptable-use.html"],async(req,res)=>{
  const page=res.locals.analytics;
  const file=req.path==="/index.html"||req.path==="/"?"index.html":req.path.slice(1);
  legalRobots(res,file);
  // Read rather than sendFile so the page is localised and gets consent controls.
  const html=await readFile(path.join(root,file),"utf8");
  return res.type("html").send(renderAnalytics(html,page));
});
app.use((req,res)=>{
  if((req.method==="GET"||req.method==="HEAD")&&!req.path.startsWith("/api/")&&!req.path.startsWith("/help/"))
    return notFoundPage().then(html=>res.status(404).type("html").send(html));
  res.status(404).send(page(t("errors.notFoundTitle"),'<h1>'+t("errors.notFound")+'</h1><p><a href="/">'+t("errors.returnHome")+'</a></p>'));
});
app.use((err,req,res,next)=>{
  if(res.headersSent)return next(err);
  const status=err instanceof NotFound?404:err.status===413?413:[400,402,403,404,409,429].includes(err.status)?err.status:503;
  noStore(res);
  if(req.path.startsWith("/api/"))return res.status(status).json({error:status===404?"Not found":status===429?"Please try again later":"Unable to complete the request",...(status>=500?{reference:res.locals.requestId}:{})});
  res.status(status).send(page(t(status===404?"errors.notFoundTitle":"errors.unavailableTitle"),'<h1>'+t(status===404?"errors.notFound":status===429?"errors.tryLater":"errors.failed")+'</h1>'+(status>=500?'<p>'+t("errors.reference",{reference:'<code>'+esc(res.locals.requestId)+'</code>'})+'</p><p><a href="'+ticketPath(res.locals.requestId)+'">'+t("errors.contactSupport")+'</a></p>':'')+'<p>'+t("errors.helpOrEmail")+'</p>',{privatePage:req.path.startsWith("/help/conversations")}));
});
const server=app.listen(Number(process.env.PORT||3000),"0.0.0.0",()=>console.log(JSON.stringify({event:"ready",service:"wefix-website",product:"wefix"})));
server.requestTimeout=60000;server.headersTimeout=15000;
worker.start();
let stopping=false;
for(const signal of ["SIGTERM","SIGINT"])process.on(signal,async()=>{
  if(stopping)return;stopping=true;
  const closed=new Promise(resolve=>server.close(resolve));server.closeIdleConnections();
  try{await worker.stop();await closed;await pool.end();process.exitCode=0;}catch{process.exitCode=1;}
});
