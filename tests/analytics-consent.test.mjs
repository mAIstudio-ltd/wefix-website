import test from "node:test";
import assert from "node:assert/strict";
import {analyticsPage,analyticsCsp,renderAnalytics,consentChoice,websiteCsp,trackedPath,uatAnalytics,uatContainerId} from "../server/analytics.mjs";
import {readPreference,preferenceCookie,preferenceName,consentState,cleanLanding,startContainer,clearAnalyticsCookies,browserPreference,pageLocation} from "../js/analytics-consent.js";
const id="GTM-KP4VPD6Z", opts={approved:true,production:true,id};
const accept=preferenceName+"=accepted",reject=preferenceName+"=rejected";
test("policy and route gate preserve disabled HTML and strict CSP",()=>{
  const html="<body>unchanged</body>";
  for(const options of [{...opts,approved:false},{...opts,production:false},{...opts,path:"/help/conversations"},{...opts,path:"/billing/checkout"},{...opts,search:"?x=1"},{...opts,id:""}]){
    const page=analyticsPage(options,accept);
    assert.equal(renderAnalytics(html,page),html);
    assert.deepEqual(analyticsCsp(page),{script:"",image:"",connect:""});
  }
});
test("preference parsing fails closed and matches browser",()=>{
  for(const [header,expected] of [["",""],[accept,"accepted"],[reject,"rejected"],[accept+"; "+reject,""],[preferenceName+"=other",""],["other=1; "+accept,"accepted"]]){
    assert.equal(consentChoice(header),expected);
    assert.equal(readPreference(header),expected);
  }
  assert.match(preferenceCookie("accepted"),/Max-Age=15552000; Secure; SameSite=Lax$/);
  assert.throws(()=>preferenceCookie("unknown"));
});
test("only accepted preference expands CSP; controls appear on eligible landing",()=>{
  for(const cookie of ["",reject,accept]){
    const page=analyticsPage(opts,cookie);
    const markup=renderAnalytics("<body>test</body>",page);
    assert.match(markup,/Cookie settings/);
    assert.match(markup,/Accept analytics/);
    assert.match(markup,/Reject analytics/);
    assert.equal(page.load,cookie===accept);
    assert.equal(Boolean(analyticsCsp(page).script),cookie===accept);
    assert(!markup.includes("googletagmanager.com"));
  }
});
function fixture(cookie=accept,url="https://wefix.pics/"){
  const scripts=[];const doc={cookie,head:{append:s=>scripts.push(s)},createElement:()=>({}),getElementById:id=>scripts.find(s=>s.id===id)};
  const win={location:new URL(url)};
  return {doc,win,scripts};
}
test("loader does not make requests until approved response and explicit consent",()=>{
  for(const [cookie,url,load] of [["","https://wefix.pics/",true],[reject,"https://wefix.pics/",true],[accept,"https://wefix.pics/",false],[accept,"https://wefix.pics/?email=private",true],[accept,"https://wefix.pics/#private",true],[accept,"http://wefix.pics/",true],[accept,"https://wefix.pics/help/conversations",true],[accept,"https://wefix.pics/help?q=x",true],[accept,"https://uat.wefix.pics/help",true],[accept,"https://evil.example/",true]]){
    const f=fixture(cookie,url);assert.equal(startContainer({...f,id,load}),false);assert.equal(f.scripts.length,0);assert.equal(f.win.dataLayer,undefined);
  }
});
test("loader initializes consent before GTM and only once",()=>{
  const f=fixture();
  assert(cleanLanding(f.win.location));
  assert.equal(startContainer({...f,id,load:true}),true);
  assert.equal(startContainer({...f,id,load:true}),false);
  assert.equal(f.scripts.length,1);
  assert.equal(f.scripts[0].src,"https://www.googletagmanager.com/gtm.js?id="+id);
  assert.deepEqual(Array.from(f.win.dataLayer[0]),["consent","default",consentState(false)]);
  assert.deepEqual(Array.from(f.win.dataLayer[1]),["consent","update",consentState(true)]);
  assert.equal(f.win.dataLayer[2].event,"gtm.js");
  assert.equal(f.win.dataLayer.length,4);
  assert.deepEqual(f.win.dataLayer[3],{event:"wefix_page_view",page_location:"https://wefix.pics/",page_referrer:"",site_language:"en"});
});
test("withdrawal deletes only known GA cookie names",()=>{
  const writes=[];const doc={get cookie(){return "_ga=1; _ga_ABC=2; auth=3; "+accept},set cookie(v){writes.push(v)}};
  clearAnalyticsCookies(doc);assert.equal(writes.length,4);assert(writes.every(v=>/^_ga(?:_ABC)?=; Max-Age=0;/.test(v)));
});

test("privacy settings never expand CSP, even with accepted consent",()=>{
  for(const cookie of ["",accept,reject]){
    const page=analyticsPage({...opts,path:"/privacy.html"},cookie);
    assert.equal(page.preferences,true);
    assert.equal(page.containerId,"");
    assert.equal(page.load,false);
    assert.match(renderAnalytics("<body>policy</body>",page),/Cookie settings/);
    assert(!websiteCsp("/privacy.html",page).includes("google"));
  }
  const denied=analyticsPage({...opts,approved:false,path:"/privacy.html"},accept);
  assert.equal(denied.preferences,false);
  assert.equal(renderAnalytics("<body>policy</body>",denied),"<body>policy</body>");
});

test("public section anchors are safe; arbitrary fragments and queries are not",()=>{
  for(const anchor of ["","#main","#top","#what","#examples","#how","#pricing","#waitlist","#faq"]){
    const f=fixture(accept,"https://wefix.pics/"+anchor);
    assert.equal(cleanLanding(f.win.location),true);
    assert.equal(startContainer({...f,id,load:true}),true);
    assert.deepEqual(f.win.dataLayer.find(x=>x.event==="wefix_page_view"),{event:"wefix_page_view",page_location:"https://wefix.pics/",page_referrer:"",site_language:"en"});
  }
  for(const url of ["https://wefix.pics/#waitlist?private","https://wefix.pics/#%77aitlist","https://wefix.pics/#private","https://wefix.pics/?x=1#waitlist"])assert.equal(cleanLanding(new URL(url)),false);
});
test("blocked cookie reads and writes fail closed without throwing",()=>{
  const unreadable={get cookie(){throw new Error("blocked")}};
  assert.equal(browserPreference(unreadable),"");
  assert.equal(clearAnalyticsCookies(unreadable),false);
  const readonly={get cookie(){return "_ga=1; "+accept},set cookie(v){throw new Error("blocked")}};
  assert.equal(clearAnalyticsCookies(readonly),false);
  const f=fixture();
  Object.defineProperty(f.doc,"cookie",{get(){throw new Error("blocked")}});
  assert.equal(startContainer({...f,id,load:true}),false);
  assert.equal(f.scripts.length,0);
});

test("cookie policy is a preference-only surface behind the same policy gate",()=>{
  for(const cookie of ["",accept,reject]){
    const page=analyticsPage({...opts,path:"/cookies.html"},cookie);
    assert.equal(page.preferences,true);
    assert.equal(page.containerId,"");
    assert.equal(page.load,false);
    assert.match(renderAnalytics("<body>policy</body>",page),/Cookie settings/);
    assert(!websiteCsp("/cookies.html",page).includes("google"));
  }
  for(const overrides of [{approved:false},{production:false},{id:""},{search:"?x=1"}]){
    const page=analyticsPage({...opts,path:"/cookies.html",...overrides},accept);
    assert.equal(page.preferences,false);
    assert.equal(renderAnalytics("<body>policy</body>",page),"<body>policy</body>");
  }
});

test("public Help Centre pages are tracked; private, query and unknown paths are not",()=>{
  for(const path of ["/","/index.html","/help","/help/categories/photos-and-quality","/help/articles/why-wont-my-photo-upload"])assert.equal(trackedPath(path),true,path);
  for(const path of ["/help/conversations","/help/conversations/new","/help/guides/upload","/help/articles/Bad_Slug","/help/articles/a/b","/app","/billing/checkout","/sign-in","/privacy.html"])assert.equal(trackedPath(path),false,path);
  const page=analyticsPage({...opts,path:"/help/articles/why-wont-my-photo-upload"},accept);
  assert.equal(page.load,true);assert.match(websiteCsp("/help/articles/why-wont-my-photo-upload",page),/googletagmanager/);
  for(const path of ["/help/conversations","/billing/checkout","/billing/return","/account/deleted","/sign-in/confirm"]){
    const p=analyticsPage({...opts,path},accept);assert.equal(p.preferences,false,path);assert.equal(p.load,false,path);
  }
  assert.equal(analyticsPage({...opts,path:"/help",search:"?q=upload"},accept).preferences,false);
});
test("help pages report only their canonical address",()=>{
  const f=fixture(accept,"https://wefix.pics/help/articles/why-wont-my-photo-upload");
  assert.equal(startContainer({...f,id,load:true}),true);
  assert.deepEqual(f.win.dataLayer.find(x=>x.event==="wefix_page_view"),{event:"wefix_page_view",page_location:"https://wefix.pics/help/articles/why-wont-my-photo-upload",page_referrer:"",site_language:"en"});
  assert.equal(pageLocation(new URL("https://wefix.pics/index.html")),"https://wefix.pics/");
  for(const url of ["https://wefix.pics/help#private","https://wefix.pics/help/articles/x?email=a","https://wefix.pics/help/conversations"])assert.equal(cleanLanding(new URL(url)),false,url);
});
test("UAT opens the gate with a test container only and never the production container",()=>{
  assert.equal(uatAnalytics({MAI_LOGS_ENVIRONMENT:"uat"}),true);
  assert.equal(uatAnalytics({MAI_LOGS_ENVIRONMENT:"uat",RELEASE_TAG:"v1.0.0"}),false);
  assert.equal(uatAnalytics({MAI_LOGS_ENVIRONMENT:"production"}),false);
  assert.equal(uatContainerId("GTM-KP4VPD6Z"),"");assert.equal(uatContainerId("GTM-TEST1234"),"GTM-TEST1234");
  const noContainer=analyticsPage({uat:true,production:true,path:"/help",id:""},"");
  assert.equal(noContainer.preferences,true);assert.equal(noContainer.load,false);assert.equal(noContainer.host,"uat.wefix.pics");
  assert.match(renderAnalytics("<body>x</body>",noContainer),/data-host="uat\.wefix\.pics"/);
  const prodId=analyticsPage({uat:true,production:true,path:"/help",id:uatContainerId("GTM-KP4VPD6Z")},accept);
  assert.equal(prodId.load,false);
  const test=analyticsPage({uat:true,production:true,path:"/help",id:uatContainerId("GTM-TEST1234")},accept);
  assert.equal(test.load,true);
  const f=fixture(accept,"https://uat.wefix.pics/help");
  assert.equal(startContainer({...f,id:"GTM-TEST1234",load:true,host:"uat.wefix.pics"}),true);
  assert.equal(f.win.dataLayer.find(x=>x.event==="wefix_page_view").page_location,"https://uat.wefix.pics/help");
  const g=fixture(accept,"https://uat.wefix.pics/help");
  assert.equal(startContainer({...g,id:"GTM-TEST1234",load:true}),false);
  assert.equal(analyticsPage({uat:false,production:true,path:"/help",id:""},"").preferences,false);
});
test("cookie settings live in the footer and the banner stays closed after a choice",()=>{
  const html='<footer><nav aria-label="Footer"><a href="/terms.html">Terms</a></nav></footer></body>';
  const first=renderAnalytics(html,analyticsPage({...opts,path:"/help"},""));
  assert.match(first,/<a href="\/terms.html">Terms<\/a><button type="button" class="footer-cookie-settings" data-cookie-settings aria-controls="analytics-consent" aria-expanded="true">Cookie settings<\/button><\/nav>/);
  assert.doesNotMatch(first,/<aside[^>]* hidden>/);
  for(const cookie of [accept,reject]){
    const later=renderAnalytics(html,analyticsPage({...opts,path:"/help"},cookie));
    assert.match(later,/<aside id="analytics-consent"[^>]* hidden>/);assert.match(later,/aria-expanded="false">Cookie settings/);
  }
});
test("the banner comes straight after the skip link so it is reached first",()=>{
  const html='<body class="x"><a class="skip" href="#main">Skip to content</a><header><a href="/">Home</a></header><footer><nav aria-label="Footer"><a href="/terms.html">Terms</a></nav></footer></body>';
  const out=renderAnalytics(html,analyticsPage({...opts,path:"/help"},""));
  assert.match(out,/^<body class="x"><a class="skip" href="#main">Skip to content<\/a><aside id="analytics-consent"/);
  assert.match(out,/<script type="module" src="\/js\/analytics-consent.js"><\/script><\/body>$/);
  const noSkip=renderAnalytics('<body><header></header></body>',analyticsPage({...opts,path:"/help"},""));
  assert.match(noSkip,/^<body><aside id="analytics-consent"/);
});
