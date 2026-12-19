import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {createServer} from "node:http";
import {once} from "node:events";
const require=createRequire(process.env.WEFIX_BROWSER_PACKAGE);
const {chromium}=require("playwright");
const base="http://127.0.0.1:8082";
const waitlist=base+"/api/waitlist";
const pricing=base+"/api/pricing";
const browser=await chromium.launch({headless:true});
try {
  for(const viewport of [{width:1440,height:1000},{width:390,height:844}]){
    const page=await browser.newPage({viewport,reducedMotion:"reduce"});
    const errors=[];
    page.on("pageerror",error=>errors.push(String(error)));
    const blocked=[];
    page.on("console",message=>{if(message.text().includes("Content Security Policy"))blocked.push(message.text());});
    let pricingFail=false;
    await page.route(pricing,async route=>{
      assert.equal(route.request().method(),"GET");
      if(pricingFail)return route.fulfill({status:503,body:"unavailable"});
      await route.continue();
    });
    let submissions=0;
    let fail=false;
    await page.route(waitlist,async route=>{
      const req=route.request();
      assert.equal(req.method(),"POST");
      assert.match(req.headers()["content-type"],/application\/x-www-form-urlencoded/);
      assert.match(req.postData(),/parity%40example\.invalid/);
      assert.match(req.postData(),/consent=on/);
      submissions++;
      if(fail)return route.fulfill({status:503,contentType:"application/json",body:JSON.stringify({ok:false})});
      // The real endpoint stores the signup in the CI database. CI serves the
      // site on 127.0.0.1 while its configured origin is https://wefix.pics.
      // Chromium won't let a route rewrite Origin, so forward it ourselves.
      const response=await route.fetch({headers:{...req.headers(),origin:"https://wefix.pics"}});
      if(response.status()!==200)console.error("waitlist endpoint returned",response.status(),await response.text());
      await route.fulfill({response});
    });
    const assetErrors=[];
    page.on("response",response=>{if(response.url().startsWith(base+"/")&&/\/(?:assets|css|js)\//.test(response.url())&&response.status()>=400)assetErrors.push(response.url());});
    await page.goto(base+"/",{waitUntil:"networkidle"});
    await page.locator("#pack-live").waitFor({state:"visible"});
    // CI's WEFIX_CREDIT_PACKAGES: one "small" pack, 10 credits for €1.00.
    assert.equal(await page.locator("#pack-grid .pack-card b").textContent(),"Small");
    assert.match(await page.locator("#pack-grid .pack-price").textContent(),/€1\.00/);
    assert.match(await page.locator("#pack-from").textContent(),/from €0\.100/);
    assert.equal(await page.locator("#pack-status").isVisible(),false);
    assert.equal(await page.title(),"WeFix: upscale small photos, restore old ones");
    assert.equal(await page.locator(".compare input[type=range]").count(),6);
    assert.equal(await page.locator("#examples .example").count(),4);
    assert.equal(await page.locator("#tab-upscale").getAttribute("aria-selected"),"true");
    assert(await page.locator('header a[href="/help"]').isVisible());
    assert.equal(await page.locator("[data-app-link]").first().getAttribute("href"),"/app");
    await page.locator("#tab-restore").click();
    assert(await page.locator("#panel-restore").isVisible());
    assert.equal(await page.locator("#tab-restore").getAttribute("aria-selected"),"true");
    await page.locator("#panel-restore input").evaluate(el=>{el.value="67";el.dispatchEvent(new Event("input",{bubbles:true}));});
    assert.equal(await page.locator("#panel-restore .compare").evaluate(el=>el.style.getPropertyValue("--pos")),"67%");
    await page.locator("#tab-restore").focus();
    await page.keyboard.press("ArrowLeft");
    assert(await page.locator("#panel-upscale").isVisible());
    await page.locator("#examples .example").last().scrollIntoViewIfNeeded();
    for(const slider of await page.locator("#examples input[type=range]").all()){
      await slider.evaluate(el=>{el.value="25";el.dispatchEvent(new Event("input",{bubbles:true}));});
    }
    assert.equal(await page.locator("#examples .compare").evaluateAll(els=>els.every(el=>el.style.getPropertyValue("--pos")==="25%")),true);
    await page.locator("#faq details").first().locator("summary").click();
    assert.equal(await page.locator("#faq details").first().getAttribute("open"),"");
    const dimensions=await page.evaluate(()=>({w:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));
    assert(dimensions.scroll<=dimensions.w+1,"Unexpected horizontal overflow");
    await page.locator("#wl-email").fill("parity@example.invalid");
    await page.locator("#waitlist-form button").click();
    await page.waitForFunction(()=>document.querySelector(".wl-status").textContent.includes("Tick the box"));
    assert.equal(submissions,0);
    await page.locator("#waitlist-form input[name=consent]").check();
    fail=true;
    await page.locator("#waitlist-form button").click();
    await page.waitForFunction(()=>document.querySelector(".wl-status").textContent.includes("didn't go through"));
    fail=false;
    await page.locator("#waitlist-form button").click();
    await page.waitForFunction(()=>document.querySelector(".wl-status").textContent.includes("You're on the list"));
    assert.equal(submissions,2);
    assert.equal(await page.locator("#wl-email").inputValue(),"");
    assert.deepEqual(errors,[]);
    assert.deepEqual(blocked,[]);
    assert.deepEqual(assetErrors,[]);
    const headerLabels=await page.locator("header nav a").allTextContents();
    const footerLabels=await page.locator("footer nav a").allTextContents();
    await page.locator('header a[href="/help"]').click();
    await page.waitForURL(base+"/help");
    assert(await page.getByRole("heading",{name:"How can we help?"}).isVisible());
    assert.deepEqual(await page.locator("header nav a").allTextContents(),headerLabels);
    assert.deepEqual(await page.locator("footer nav a").allTextContents(),footerLabels);
    assert.equal(await page.locator('header a[href="/#pricing"]').count(),1);
    const upload=page.getByRole("link",{name:"Upload a photo",exact:true});
    assert(await upload.isVisible());
    assert.equal(await upload.getAttribute("href"),"/app");
    assert.equal(await page.locator('header a[href="/app"]').count(),1);
    assert.equal(await page.getByText("Need more help?",{exact:true}).count(),0);
    const redirect=await page.request.get(base+"/app",{maxRedirects:0});
    assert.equal(redirect.status(),303);
    assert.equal(redirect.headers().location,"/sign-in?next=app");
    assert.match(redirect.headers()["cache-control"],/no-store/);
    const loginPage=await page.request.get(base+"/sign-in?next=app");
    assert.match(await loginPage.text(),/data-app-signin/);
    for(const route of ["/api/wefix/dashboard","/api/wefix-media/photo/00000000-0000-0000-0000-000000000000/full","/api/waitlist"]){
      assert.equal((await page.request.get(base+route)).status(),404);
      if(route!=="/api/waitlist")assert.equal((await page.request.post(base+route,{data:{}})).status(),404);
    }
    // Waitlist signups must come from this site's own pages.
    assert.equal((await page.request.post(base+"/api/waitlist",{form:{email:"x@example.invalid",consent:"on"}})).status(),403);
    assert.equal((await page.request.post(base+"/api/waitlist",{headers:{origin:"https://wefix.pics"},form:{email:"not-an-email",consent:"on"}})).status(),400);
    const joined=await page.request.post(base+"/api/waitlist",{headers:{origin:"https://wefix.pics"},form:{email:"direct@example.invalid",consent:"on"}});
    assert.equal(joined.status(),200,await joined.text());
    await page.getByRole("link",{name:"Getting started",exact:true}).click();
    await page.getByRole("link",{name:"A fixture help article",exact:true}).click();
    assert(await page.getByText("This is a published fixture.").isVisible());
    // On short pages the footer reaches the viewport bottom; on long pages it
    // remains in normal document flow instead of overlaying content.
    const short=await page.evaluate(()=>({bottom:document.querySelector("footer").getBoundingClientRect().bottom,height:innerHeight,position:getComputedStyle(document.querySelector("footer")).position}));
    assert(short.bottom>=short.height-1);
    assert.notEqual(short.position,"fixed");
    const previous=page.viewportSize();
    await page.setViewportSize({width:previous.width,height:300});
    const long=await page.evaluate(()=>({bottom:document.querySelector("footer").getBoundingClientRect().bottom+scrollY,height:innerHeight}));
    assert(long.bottom>long.height);
    await page.setViewportSize(previous);
    assert.equal(await page.getByText("Need more help?",{exact:true}).count(),0);
    assert.equal((await page.request.get(base+"/help/articles/wefix-ci-draft")).status(),404);
    await page.goto(base+"/help?q=fixture");
    assert(await page.getByRole("link",{name:"A fixture help article",exact:true}).isVisible());
    assert.equal(await page.getByText("Private draft fixture").count(),0);
    // Search updates without navigating, without sending typed text over
    // the network. The GET form remains a server-rendered fallback.
    const search=page.getByRole("searchbox",{name:"Search help articles"});
    const requests=[];
    const capture=req=>requests.push(req.url());
    page.on("request",capture);
    await search.fill("Why won't my photo upload?");
    await page.waitForFunction(()=>document.querySelector("#help-results article:not([hidden]) h3 a")?.textContent==="Why won't my photo upload?");
    assert.equal(await page.locator("#help-results article:not([hidden])").first().locator("h3 a").textContent(),"Why won't my photo upload?");
    assert.equal(await page.locator("#help-browse").isVisible(),false);
    await search.fill("colorize black white");
    assert(await page.getByRole("link",{name:"Can I add colour to a black-and-white photo?",exact:true}).isVisible());
    await search.fill("nonexistentxyz");
    assert(await page.getByText("No matching articles.",{exact:false}).isVisible());
    assert.equal(await page.getByRole("link",{name:"Open My Tickets",exact:true}).count(),0);
    await page.getByRole("button",{name:"Clear",exact:true}).click();
    assert(await page.getByRole("heading",{name:"Browse by topic",exact:true}).isVisible());
    assert.deepEqual(requests,[]);
    page.off("request",capture);
    await page.getByRole("link",{name:"Uploading photos",exact:true}).click();
    await page.waitForURL(base+"/help/guides/upload");
    assert.equal(await page.getByText("Need more help?",{exact:true}).count(),0);
    await page.getByRole("link",{name:"Why won't my photo upload?",exact:true}).click();
    assert(await page.getByRole("heading",{name:"Related articles",exact:true}).isVisible());
    assert(await page.getByRole("link",{name:"Which photos can I upload?",exact:true}).isVisible());
    assert.equal((await page.request.get(base+"/help/guides/constructor")).status(),404);
    assert.equal((await page.request.get(base+"/help/articles/wefix-restore-a-photo")).status(),404);
    const restore=await page.request.get(base+"/help/guides/restore");
    assert.equal(restore.status(),200);
    assert(!(await restore.text()).includes("CI_RESTORE_DRAFT_MUST_NOT_LEAK"));
    const noJS=await browser.newPage({viewport,javaScriptEnabled:false});
    await noJS.goto(base+"/help");
    await noJS.getByRole("searchbox",{name:"Search help articles"}).fill("upload photo");
    await noJS.getByRole("button",{name:"Search",exact:true}).click();
    assert(await noJS.getByRole("link",{name:"Why won't my photo upload?",exact:true}).isVisible());
    assert.equal(await noJS.locator("#help-results article:not([hidden])").first().locator("h3 a").textContent(),"Why won't my photo upload?");
    await noJS.close();
    await page.goto(base+"/help");
    assert.deepEqual(errors,[]);
    assert.deepEqual(blocked,[]);
    assert.deepEqual(assetErrors,[]);
    assert.equal(await page.getByRole("link",{name:"My Tickets",exact:true}).count(),0);
    await page.goto(base+"/help/conversations");
    await page.waitForURL("**/sign-in?next=tickets");
    assert(await page.getByRole("button",{name:"Continue with Google"}).isVisible());
    assert(await page.getByText("Continue securely with your Google account to view and manage your support tickets.",{exact:true}).isVisible());
    assert.deepEqual(await page.locator("header nav a").allTextContents(),headerLabels);
    assert.equal(await page.locator("a[href='mailto:support@wefix.pics']").count(),0);
    // Exercise the shipped anonymous support continuation, including the
    // real browser script. Intercept OAuth initiation only: no external login.
    const reference="550e8400-e29b-41d4-a716-446655440000";
    const ticket="/help/conversations/new";
    const login="/sign-in?next=new-ticket";
    const denied=await page.request.get(base+ticket+"?reference="+reference,{maxRedirects:0});
    assert.equal(denied.status(),303);
    assert.equal(denied.headers().location,login+"&reference="+reference);
    assert.match(denied.headers()["cache-control"],/no-store/);
    // The production image must retain its privacy policy outside ticket routes.
    const policy=denied.headers()["referrer-policy"];
    assert.equal(policy,"same-origin");
    assert.equal((await page.request.get(base+"/help")).headers()["referrer-policy"],"no-referrer");
    assert.equal((await page.request.get(base+"/help/conversations/1",{maxRedirects:0})).headers()["referrer-policy"],policy);
    // Reproduce a native form navigation using the actual ticket route's policy.
    // Use a disposable loopback fixture; no authenticated session or Chatwoot writes.
    const formPage=await browser.newPage({javaScriptEnabled:false});
    let submittedOrigin;
    const fixture=createServer((req,res)=>{
      if(req.method==="POST"){
        submittedOrigin=req.headers.origin;
        res.end("Fixture submitted");
      }else{
        res.writeHead(200,{"Referrer-Policy":policy,"Content-Type":"text/html"});
        res.end('<form method="post" action="'+ticket+'"><button>Send ticket</button></form>');
      }
    });
    try{
      fixture.listen(0,"127.0.0.1");
      await once(fixture,"listening");
      const fixtureOrigin="http://127.0.0.1:"+fixture.address().port;
      await formPage.goto(fixtureOrigin+ticket);
      await formPage.getByRole("button",{name:"Send ticket"}).click();
      await formPage.getByText("Fixture submitted").waitFor();
      assert.equal(submittedOrigin,fixtureOrigin,"Native support POST must carry the actual origin");
    }finally{
      await formPage.close();
      fixture.close();
    }
    for(const query of ["?reference="+encodeURIComponent("https://evil.invalid"),
                        "?reference="+reference+"&reference="+reference]){
      const invalid=await page.request.get(base+ticket+query,{maxRedirects:0});
      assert.equal(invalid.status(),303);
      assert.equal(invalid.headers().location,login);
    }
    await page.goto(base+ticket+"?reference="+reference);
    await page.waitForURL(base+login+"&reference="+reference);
    assert(await page.getByText("Continue securely with your Google account to send your support ticket.",{exact:true}).isVisible());
    const signInButton=page.getByRole("button",{name:"Continue with Google"});
    assert.equal(await signInButton.getAttribute("data-support-reference"),reference);
    let oauthBody;
    await page.route(base+"/api/auth/sign-in/social",async route=>{
      oauthBody=route.request().postDataJSON();
      await route.fulfill({status:503,contentType:"application/json",body:"{}"});
    });
    await signInButton.click();
    await page.waitForFunction(()=>document.querySelector("#auth-status").textContent.includes("unavailable"));
    assert.equal(oauthBody.provider,"google");
    assert.equal(oauthBody.callbackURL,ticket+"?reference="+reference);
    assert.equal(oauthBody.errorCallbackURL,login+"&error=1&reference="+reference);
    await page.unroute(base+"/api/auth/sign-in/social");
    await page.goto(base+login+"&error=1&reference="+reference);
    assert(await page.getByRole("alert").getByText("Sign-in did not complete. Please try again.").isVisible());
    assert.equal(await page.getByRole("button",{name:"Continue with Google"}).getAttribute("data-support-reference"),reference);
    await page.goto(base+login+"&reference="+encodeURIComponent('"><script>alert(1)</script>'));
    assert.equal(await page.getByRole("button",{name:"Continue with Google"}).getAttribute("data-support-reference"),null);
    assert.deepEqual(errors,[]);
    assert.deepEqual(blocked,[]);
    pricingFail=true;
    await page.goto(base+"/?theme=warm",{waitUntil:"networkidle"});
    assert.equal(await page.locator("#pack-live").isVisible(),false);
    assert.equal(await page.locator("#pack-status").isVisible(),false);
    assert.match(await page.locator("#pack-from").textContent(),/€ —/);
    assert.deepEqual(blocked,[]);
    assert.equal(await page.locator("html").getAttribute("data-theme"),"warm");
    await page.close();
  }
  console.log("WEFIX_MARKETING_AND_HELP_BROWSER_PARITY=PASS");
}finally{await browser.close();}
