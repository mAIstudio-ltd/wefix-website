// Isolated browser acceptance. Route every request to local files or fixtures.
// Real HTTPS origin semantics, cookies, CSP and browser events; no Google calls.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFile} from "node:fs/promises";
import {analyticsPage,renderAnalytics,websiteCsp} from "../server/analytics.mjs";
const {chromium}=createRequire(process.env.WEFIX_BROWSER_PACKAGE)("playwright");
const origin="https://wefix.pics",id="GTM-KP4VPD6Z";
const fixture=await readFile(new URL("../index.html",import.meta.url),"utf8");
const privacy=await readFile(new URL("../privacy.html",import.meta.url),"utf8");
const cookies=await readFile(new URL("../cookies.html",import.meta.url),"utf8");
const browser=await chromium.launch({headless:true});
const context=await browser.newContext({reducedMotion:"reduce",serviceWorkers:"block"});
let approved=true, requests=0, fail=false;
const unexpected=[];
const mime={".js":"application/javascript",".css":"text/css",".svg":"image/svg+xml",".webp":"image/webp",".png":"image/png",".jpg":"image/jpeg",".woff2":"font/woff2"};
await context.route("**/*",async route=>{
  const req=route.request(),u=new URL(req.url());
  if(u.origin===origin){
    if(["/","/index.html","/privacy.html","/cookies.html","/help/conversations"].includes(u.pathname)){
      const headers=await req.allHeaders();
      const page=analyticsPage({approved,production:true,path:u.pathname,search:u.search,id},headers.cookie);
      const html=u.pathname==="/cookies.html"?cookies:u.pathname==="/privacy.html"?privacy:u.pathname==="/help/conversations"?"<body>Private help</body>":fixture;
      return route.fulfill({contentType:"text/html",headers:{"content-security-policy":websiteCsp(u.pathname,page),"cache-control":"private, no-store","referrer-policy":"no-referrer"},body:renderAnalytics(html,page)});
    }
    if(/^\/(js|css|assets)\/[A-Za-z0-9_./-]+$/.test(u.pathname)&&!u.pathname.includes("..")){
      try{
        const body=await readFile(new URL(".."+u.pathname,import.meta.url));
        const ext=u.pathname.slice(u.pathname.lastIndexOf("."));
        return route.fulfill({contentType:mime[ext]||"application/octet-stream",body});
      }catch{return route.fulfill({status:404,body:"not found"});}
    }
  }
  if(u.origin==="https://www.googletagmanager.com"&&u.pathname==="/gtm.js"&&u.searchParams.get("id")===id){
    requests++;
    return route.fulfill({contentType:"application/javascript",body:"window.__mockGtmLoaded=true;"});
  }
  if(u.href===origin+"/api/pricing"){
    assert.equal(req.method(),"GET");
    assert.equal(req.postData(),null);
    return route.fulfill({contentType:"application/json",body:JSON.stringify({packages:[]})});
  }
  if(u.href===origin+"/api/waitlist"){
    return route.fulfill({status:fail?503:200,contentType:"application/json",body:JSON.stringify({ok:!fail})});
  }
  if(u.href===origin+"/app")return route.fulfill({status:303,headers:{location:"/sign-in?next=app"}});
  if(u.href===origin+"/sign-in?next=app")return route.fulfill({contentType:"text/html",body:"<body>Sign in</body>"});
  unexpected.push(u.origin+u.pathname);
  return route.abort();
});
const page=await context.newPage();
const events=async p=>p.evaluate(()=>Array.from(window.dataLayer||[]).filter(x=>x.event).map(x=>x.event));
const choose=async(p,name)=>{
  const button=p.getByRole("button",{name,exact:true});
  if(!await button.isVisible())await p.getByRole("button",{name:"Cookie settings",exact:true}).click();
  await Promise.all([p.waitForEvent("load"),button.click()]);
};
const waitLoaded=async p=>p.waitForFunction(()=>window.__mockGtmLoaded===true);
try{
  approved=false;
  await page.goto(origin+"/");
  assert.equal(await page.locator("#analytics-consent").count(),0);
  assert.equal(requests,0);
  await page.goto(origin+"/cookies.html");
  assert.equal(await page.locator("#analytics-consent").count(),0);
  assert.equal(requests,0);
  approved=true;
  await page.goto(origin+"/");
  assert(await page.getByRole("button",{name:"Reject analytics",exact:true}).isVisible());
  assert.equal(requests,0);
  await choose(page,"Reject analytics");
  assert.equal(requests,0);
  assert.deepEqual(await events(page),[]);
  await choose(page,"Accept analytics");
  await waitLoaded(page);
  assert.equal(requests,1);
  assert.deepEqual(await events(page),["gtm.js","wefix_page_view"]);
  assert.equal(await page.evaluate(()=>window.dataLayer.filter(x=>x.event==="wefix_page_view")[0].page_location),origin+"/");
  // Ordinary in-page navigation must preserve the eligible landing funnel.
  await page.locator('a[href="#waitlist"]').first().click();
  await page.waitForFunction(()=>location.hash==="#waitlist");
  assert.equal(requests,1);
  // Actual waitlist code: failed responses never emit a conversion.
  await page.locator("#wl-email").fill("analytics@example.invalid");
  await page.locator("#waitlist-form input[name=consent]").check();
  fail=true;
  await page.locator("#waitlist-form button").click();
  await page.waitForFunction(()=>document.querySelector(".wl-status").textContent.includes("didn't go through"));
  assert(!(await events(page)).includes("waitlist_joined"));
  fail=false;
  await page.locator("#waitlist-form button").click();
  await page.waitForFunction(()=>document.querySelector(".wl-status").textContent.includes("You're on the list"));
  assert.equal((await events(page)).filter(e=>e==="waitlist_joined").length,1);
  assert(!JSON.stringify(await page.evaluate(()=>window.dataLayer)).includes("analytics@example.invalid"));
  // Privacy page never loads GTM and can revoke consent in another tab.
  const prefs=await context.newPage();
  await prefs.goto(origin+"/cookies.html");
  assert.equal(await prefs.getByRole("heading",{name:"Cookie policy",exact:true}).count(),1);
  assert.equal(await prefs.locator("#analytics-consent").getAttribute("data-load"),"no");
  assert.equal(requests,1);
  assert.equal(await prefs.locator("#analytics-consent").count(),1);
  assert.deepEqual(await events(prefs),[]);
  await page.evaluate(()=>{document.cookie="_ga=fixture; Path=/; Secure";document.cookie="_ga_TEST=fixture; Path=/; Secure";});
  await choose(prefs,"Reject analytics");
  await page.waitForFunction(()=>document.querySelector("#analytics-consent")?.dataset.load==="no"&&!window.__mockGtmLoaded);
  assert.equal(requests,1);
  assert.deepEqual(await events(page),[]);
  assert(!(await context.cookies()).some(c=>/^_ga(?:_|$)/.test(c.name)));
  await prefs.close();
  await choose(page,"Accept analytics");
  await waitLoaded(page);
  assert.equal(requests,2);
  for(const url of [origin+"/?email=private",origin+"/#private",origin+"/help/conversations"]){
    await page.goto(url);
    assert.equal(await page.locator("#wefix-gtm").count(),0);
    assert.deepEqual(await events(page),[]);
  }
  assert.equal(requests,2);
  // A fragment change on an already loaded document must unload the runtime.
  await page.goto(origin+"/");
  await waitLoaded(page);
  assert.equal(requests,3);
  await page.evaluate(()=>{location.hash="private-fragment";});
  await page.waitForFunction(()=>location.hash==="#private-fragment"&&!window.__mockGtmLoaded);
  assert.equal(requests,3);
  assert.equal(await page.locator("#wefix-gtm").count(),0);
  // Simulate a browser that can read a stale grant but refuses all writes.
  await page.goto(origin+"/");
  await waitLoaded(page);
  assert.equal(requests,4);
  const blockedPrefs=await context.newPage();
  await blockedPrefs.goto(origin+"/privacy.html");
  await blockedPrefs.evaluate(()=>{
    const snapshot=document.cookie;
    Object.defineProperty(document,"cookie",{get:()=>snapshot,set:()=>{throw new Error("blocked cookie writes");}});
  });
  await blockedPrefs.getByRole("button",{name:"Cookie settings",exact:true}).click();
  await blockedPrefs.getByRole("button",{name:"Reject analytics",exact:true}).click();
  await blockedPrefs.waitForFunction(()=>document.querySelector("[data-consent-status]").textContent.includes("still reports an accepted preference"));
  await page.waitForFunction(()=>window.dataLayer?.some(x=>x.event==="wefix_consent_withdrawn"));
  assert.equal(await page.evaluate(()=>window.wefixAnalytics.track("waitlist_joined")),false);
  assert.equal((await context.cookies()).find(c=>c.name==="__Host-wefix_analytics_v1")?.value,"accepted");
  assert.equal(requests,4);
  await blockedPrefs.close();
  assert.deepEqual(unexpected,[]);
  console.log("WEFIX_ANALYTICS_BROWSER_ACCEPTANCE=PASS");
}finally{await context.close();await browser.close();}
