import test from "node:test";
import assert from "node:assert/strict";
import {createAnalytics,outboxKey,pendingSignInKey,rememberSignIn} from "../js/analytics.js";
import {bindLandingAnalytics,bindAppAnalytics,sizeBand} from "../js/landing-analytics.js";
import {bindCheckoutAnalytics} from "../js/checkout-analytics.js";
import {cleanLanding,pageLocation,siteLanguage,signInQuery,reportSignIn} from "../js/analytics-consent.js";
import {allowedSearch} from "../server/analytics.mjs";
import {ProductMetrics} from "../server/product-metrics.mjs";
const accept="__Host-wefix_analytics_v1=accepted";
function memoryStorage(){const m=new Map();return {m,getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)};}
function fakeDoc(){
  const handlers=new Map();
  return {handlers,addEventListener:(n,f)=>handlers.set(n,f),removeEventListener:n=>handlers.delete(n),
    fire:(n,e)=>handlers.get(n)?.(e)};
}
const el=attrs=>({getAttribute:k=>attrs[k]??null,hasAttribute:k=>k in attrs});
const click=(match)=>({isTrusted:true,defaultPrevented:false,button:0,target:{closest:sel=>match(sel)}});
function tracked(){
  const target={dataLayer:[]};let consent=true;
  return {target,analytics:createAnalytics({target,hasConsent:()=>consent,isActive:()=>true}),consent:v=>consent=v,events:()=>target.dataLayer.filter(m=>m.event)};
}
test("sign-in start remembers the method only with consent, and failures are reported",()=>{
  const t=tracked(),doc=fakeDoc(),storage=memoryStorage();
  bindLandingAnalytics(doc,t.analytics,{storage,location:{pathname:"/sign-in",search:"?next=app"}});
  doc.fire("click",click(sel=>sel==="[data-signin-provider]"?el({"data-signin-provider":"apple"}):null));
  assert.deepEqual(t.events(),[{event:"sign_in_started",event_params:{method:"apple"}}]);
  assert.equal(JSON.parse(storage.getItem(pendingSignInKey)).method,"apple");
  t.consent(false);storage.removeItem(pendingSignInKey);
  doc.fire("click",click(sel=>sel==="[data-signin-provider]"?el({"data-signin-provider":"google"}):null));
  assert.equal(storage.getItem(pendingSignInKey),null);
  const f=tracked(),s2=memoryStorage();rememberSignIn(s2,"google");
  bindLandingAnalytics(fakeDoc(),f.analytics,{storage:s2,location:{pathname:"/es/sign-in",search:"?next=app&error=1&error=account_not_linked"}});
  assert.deepEqual(f.events(),[{event:"sign_in_failed",event_params:{reason:"not_linked"}}]);
  assert.equal(s2.getItem(pendingSignInKey),null);
});
test("language switches report only the target language code",()=>{
  const t=tracked(),doc=fakeDoc();bindLandingAnalytics(doc,t.analytics);
  doc.fire("click",click(sel=>sel==="a[data-lang-switch]"?el({hreflang:"es",href:"/es/"}):null));
  doc.fire("click",click(sel=>sel==="a[data-lang-switch]"?el({hreflang:"en","aria-current":"true"}):null));
  assert.deepEqual(t.events(),[{event:"language_switched",event_params:{language:"es"}}]);
});
test("photo tool events carry only bands and fixed option values",()=>{
  const t=tracked(),doc=fakeDoc();bindAppAnalytics(doc,t.analytics);
  doc.fire("wefix:photo-selected",{detail:{type:"image/png",size:3*1048576,name:"grandma.png"}});
  doc.fire("wefix:photo-selected",{detail:{type:"image/gif",size:10}});
  doc.fire("wefix:photo-rejected",{detail:{reason:"size"}});
  doc.fire("submit",{target:{id:"job",elements:{mode:{value:"both"},target:{value:"4k"},colorize:{checked:true}}}});
  doc.fire("click",click(sel=>sel==="a[href]"?el({href:"/es/billing/checkout"}):null));
  doc.fire("click",click(sel=>sel==="a[href]"?el({href:"https://evil.example/billing/checkout"}):null));
  assert.deepEqual(t.events(),[
    {event:"photo_selected",event_params:{file_type:"png",size_band:"1_5mb"}},
    {event:"photo_rejected",event_params:{reason:"size"}},
    {event:"photo_fix_requested",event_params:{fix_mode:"both",target_size:"4k",colorize:"yes"}},
    {event:"buy_credits_clicked",event_params:null}]);
  assert.deepEqual([sizeBand(1),sizeBand(1048576),sizeBand(5*1048576)],["under_1mb","1_5mb","5_25mb"]);
});
test("checkout page queues steps only with consent, and test payments only on UAT",()=>{
  const detail={mode:"test",packageId:"small",amount:499,currency:"eur",credits:10,purchaseId:"1b4e28ba-2fa1-41d2-883f-0016d3cca427"};
  for(const [host,cookie,mode,queued] of [["uat.wefix.pics",accept,"test",true],["wefix.pics",accept,"test",false],["wefix.pics",accept,"live",true],["uat.wefix.pics","",'test',false],["uat.wefix.pics","__Host-wefix_analytics_v1=rejected","test",false]]){
    const doc={...fakeDoc(),cookie},storage=memoryStorage();
    const handler=bindCheckoutAnalytics(doc,{location:{hostname:host},sessionStorage:storage});
    handler({type:"wefix:purchase-verified",detail:{...detail,mode}});
    assert.equal(Boolean(storage.getItem(outboxKey)),queued,host+" "+cookie+" "+mode);
    if(queued){
      const [entry]=JSON.parse(storage.getItem(outboxKey));
      assert.deepEqual(entry.params,{package_id:"small",currency:"EUR",value:4.99,credits:10,transaction_id:detail.purchaseId});
    }
  }
});
test("app pages are tracked by fixed views and sign-in only with a reviewed query",()=>{
  const loc=(pathname,hash="",search="")=>({protocol:"https:",hostname:"wefix.pics",port:"",pathname,hash,search});
  for(const [l,expected] of [[loc("/app"),"https://wefix.pics/app"],[loc("/app","#/photos"),"https://wefix.pics/app/photos"],[loc("/es/app","#/account/cards"),"https://wefix.pics/es/app/account/cards"],
    [loc("/sign-in","","?next=app"),"https://wefix.pics/sign-in"],[loc("/billing/history"),"https://wefix.pics/billing/history"]]){
    assert.equal(cleanLanding(l),true,l.pathname+l.hash);assert.equal(pageLocation(l),expected);
  }
  for(const l of [loc("/app","#/photo/123"),loc("/app","","?card_setup=seti_1"),loc("/billing/checkout"),loc("/billing/return","","?session_id=cs_test_1"),loc("/sign-in","","?next=new-ticket&reference=x"),loc("/help/conversations")])
    assert.equal(cleanLanding(l),false,l.pathname+l.hash+l.search);
  assert.equal(siteLanguage(loc("/es/app")),"es");assert.equal(siteLanguage(loc("/app")),"en");
  for(const search of ["","?next=app","?next=billing&error=1","?error=1","?next=tickets&error=1&error=account_not_linked"]){
    assert.equal(signInQuery(search),true,search);assert.equal(allowedSearch("/sign-in",search),true,search);
  }
  for(const search of ["?next=new-ticket","?reference=1","?next=app&next=app","?next=app&x=1","?next=%61pp"]){
    assert.equal(signInQuery(search),false,search);assert.equal(allowedSearch("/sign-in",search),false,search);
  }
  assert.equal(allowedSearch("/app","?next=app"),false);
});
test("a finished sign-in is labelled by the server and reported once",async()=>{
  for(const [status,body,expected,kept] of [[200,{kind:"sign_up"},"sign_up",false],[200,{kind:"login"},"login",false],[200,{kind:null},null,false],[401,{},null,true],[503,{},null,false]]){
    const t=tracked(),storage=memoryStorage();rememberSignIn(storage,"microsoft");
    const win={fetch:async url=>{assert.equal(url,"/api/analytics/session-start");return {status,ok:status===200,json:async()=>body};}};
    await reportSignIn(win,storage,t.analytics);
    assert.deepEqual(t.events(),expected?[{event:expected,event_params:{method:"microsoft"}}]:[]);
    assert.equal(storage.getItem(pendingSignInKey)!==null,kept);
  }
});
test("product counters use only fixed labels and the saved consent choice",()=>{
  const m=new ProductMetrics();
  m.view("/",undefined,"");m.view("/",'es',accept);m.view("/app","es","__Host-wefix_analytics_v1=rejected");m.view("/help/conversations","en","");m.view("/sign-in","xx","");
  m.event("sign_up");m.event("nope");m.accountLinked("apple");m.accountLinked("magic-link");
  const out=m.exposition();
  assert.match(out,/wefix_product_page_views_total\{page="landing",locale="en",analytics_consent="none"\} 1/);
  assert.match(out,/wefix_product_page_views_total\{page="landing",locale="es",analytics_consent="accepted"\} 1/);
  assert.match(out,/wefix_product_page_views_total\{page="app",locale="es",analytics_consent="rejected"\} 1/);
  assert.match(out,/wefix_product_page_views_total\{page="sign_in",locale="en",analytics_consent="none"\} 1/);
  assert.match(out,/wefix_product_events_total\{event="sign_up"\} 1/);
  assert.match(out,/wefix_product_sign_in_methods_added_total\{provider="apple"\} 1/);
  assert.match(out,/wefix_product_sign_in_methods_added_total\{provider="other"\} 1/);
  assert(!out.includes("nope")&&!out.includes("conversations")&&!out.includes("magic"));
});
