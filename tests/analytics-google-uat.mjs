// Manual, capture-only UAT against a separately reviewed test Google container.
// The actual WeFix origin, Stripe, auth, waitlist and GA collection are NEVER
// contacted. Only explicitly allowed test GTM/GA script downloads leave Chrome.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFile} from "node:fs/promises";
import {analyticsPage,renderAnalytics,websiteCsp} from "../server/analytics.mjs";
import {testDestination,googleRequest,captureEvents} from "../deploy/analytics/capture-validation.mjs";

if(process.argv[2]!=="I_APPROVE_TEST_CONTAINER_CAPTURE_ONLY"||process.argv.length!==5)
  throw new Error("Usage: node tests/analytics-google-uat.mjs I_APPROVE_TEST_CONTAINER_CAPTURE_ONLY GTM-TESTID G-TESTID");
const dest=testDestination(process.argv[3],process.argv[4]);
const {chromium}=createRequire(process.env.WEFIX_BROWSER_PACKAGE)("playwright");
const origin="https://wefix.pics";
const landing=await readFile(new URL("../index.html",import.meta.url),"utf8");
const privacy=await readFile(new URL("../privacy.html",import.meta.url),"utf8");
const browser=await chromium.launch({headless:true});
const context=await browser.newContext({reducedMotion:"reduce",serviceWorkers:"block"});
const mime={".js":"application/javascript",".css":"text/css",".svg":"image/svg+xml",".webp":"image/webp",".png":"image/png",".jpg":"image/jpeg",".woff2":"font/woff2"};
let phase="denied",downloads=0,failWaitlist=false;
const captures=[],violations=[];
async function violation(route,label){
  violations.push(label);
  await route.abort();
}
await context.routeWebSocket("**/*",ws=>{violations.push("Unexpected WebSocket");ws.close();});
await context.route("**/*",async route=>{
  try {
    const req=route.request(),u=new URL(req.url());
    if(u.href===origin+"/api/waitlist"&&req.method()==="POST")
      return route.fulfill({status:failWaitlist?503:200,contentType:"application/json",body:JSON.stringify({ok:!failWaitlist})});
    if(u.href===origin+"/api/pricing"&&req.method()==="GET")
      return route.fulfill({contentType:"application/json",body:JSON.stringify({packages:[]})});
    if(u.origin===origin){
      if(["/","/index.html","/privacy.html","/help/conversations"].includes(u.pathname)&&req.method()==="GET"){
        const page=analyticsPage({approved:true,production:true,path:u.pathname,search:u.search,id:dest.container},(await req.allHeaders()).cookie);
        const html=u.pathname==="/privacy.html"?privacy:u.pathname==="/help/conversations"?"<body>Private fixture</body>":landing;
        return route.fulfill({contentType:"text/html",headers:{"content-security-policy":websiteCsp(u.pathname,page),"cache-control":"private, no-store","referrer-policy":"no-referrer"},body:renderAnalytics(html,page)});
      }
      if(req.method()==="GET"&&/^\/(js|css|assets)\/[A-Za-z0-9_./-]+$/.test(u.pathname)&&!u.pathname.includes("..")){
        try{
          const body=await readFile(new URL(".."+u.pathname,import.meta.url));
          return route.fulfill({contentType:mime[u.pathname.slice(u.pathname.lastIndexOf("."))]||"application/octet-stream",body});
        }catch{return route.fulfill({status:404,body:"not found"});}
      }
      return violation(route,"Unexpected first-party request");
    }
    const type=googleRequest(u.href,dest);
    if(type==="script"&&phase==="accepted"&&req.method()==="GET"&&req.resourceType()==="script"){
      const response=await route.fetch({maxRedirects:0,timeout:20000});
      if(response.status()!==200)return violation(route,"Google script unavailable or redirected");
      downloads++;
      // Do not preserve response cookies or arbitrary redirect/cache headers.
      return route.fulfill({status:200,contentType:"application/javascript",body:await response.body()});
    }
    if(type==="capture"&&phase==="accepted"&&["GET","POST"].includes(req.method())){
      captures.push(...captureEvents(u.href,req.postData()||"",dest));
      // This response is synthetic: no measurement request ever reaches GA.
      return route.fulfill({status:204,headers:{"access-control-allow-origin":origin}});
    }
    return violation(route,"Unexpected or non-consented external request");
  }catch{await violation(route,"Request validation or script download failed");}
});
const page=await context.newPage();
const choose=async name=>{
  const button=page.getByRole("button",{name,exact:true});
  if(!await button.isVisible())await page.getByRole("button",{name:"Cookie settings",exact:true}).click();
  await Promise.all([page.waitForEvent("load"),button.click()]);
};
const waitEvent=async event=>{
  // Bound the manual check; distinguish missing measurement from success.
  for(let i=0;i<100&&!captures.includes(event)&&!violations.length;i++)await new Promise(r=>setTimeout(r,200));
  assert.deepEqual(violations,[]);
  assert(captures.includes(event),"Missing captured event: "+event);
};
const settle=async()=>{await page.waitForTimeout(1000);assert.deepEqual(violations,[]);};
try{
  await page.goto(origin+"/");
  await settle();
  assert.equal(downloads,0);assert.equal(captures.length,0);
  await choose("Reject analytics");
  await settle();
  assert.equal(downloads,0);assert.equal(captures.length,0);

  phase="accepted";
  await choose("Accept analytics");
  await waitEvent("page_view");
  assert.equal(captures.filter(e=>e==="page_view").length,1);

  await page.locator("#wl-email").fill("analytics-uat@example.invalid");
  await page.locator("#waitlist-form input[name=consent]").check();
  failWaitlist=true;
  await page.locator("#waitlist-form button").click();
  await page.waitForFunction(()=>document.querySelector(".wl-status").textContent.includes("didn't go through"));
  await settle();
  assert(!captures.includes("waitlist_joined"));
  failWaitlist=false;
  await page.locator("#waitlist-form button").click();
  await page.waitForFunction(()=>document.querySelector(".wl-status").textContent.includes("You're on the list"));
  await waitEvent("waitlist_joined");
  assert.equal(captures.filter(e=>e==="waitlist_joined").length,1);

  // Let the real app's trusted click listener fire, then prevent navigation
  // in the test only. This proves tag mapping, not delivery across navigation.
  await page.evaluate(()=>document.addEventListener("click",event=>{
    if(event.target.closest("a[data-app-link]"))event.preventDefault();
  }));
  await page.locator("a[data-app-link]").first().click();
  await waitEvent("photo_tool_open_requested");
  assert.equal(captures.filter(e=>e==="photo_tool_open_requested").length,1);

  // Switch to the non-tracking privacy page before withdrawing. Active-tab
  // withdrawal races are covered by isolated CI and separate manual UAT.
  await page.goto(origin+"/privacy.html");
  await settle();
  const before=downloads,count=captures.length;
  phase="denied";
  await choose("Reject analytics");
  await page.goto(origin+"/");
  await settle();
  for(const url of [origin+"/?x=uat-private-marker",origin+"/#uat-private-marker",origin+"/help/conversations"]){
    await page.goto(url);await settle();
  }
  assert.equal(downloads,before);
  assert.equal(captures.length,count);
  assert.deepEqual(violations,[]);
  // Only event names/counts, never raw request data, cookies or client IDs.
  console.log("WEFIX_GOOGLE_CAPTURE_UAT=PASS",JSON.stringify({
    scriptDownloads:downloads,events:Object.fromEntries([...new Set(captures)].map(e=>[e,captures.filter(x=>x===e).length]))
  }));
}finally{await context.close();await browser.close();}
