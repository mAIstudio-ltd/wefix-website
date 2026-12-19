import test from "node:test";
import assert from "node:assert/strict";
import {analyticsConfig,containerId,analyticsPolicyApproved,productionContainer,productionContainerId,analyticsPage} from "../server/analytics.mjs";
import {createAnalytics,trackedEvents,queueEvent,drainOutbox} from "../js/analytics.js";
import {buildPlan} from "../deploy/analytics/gtm-plan.mjs";
test("policy blocks configured production container",()=>{
  assert.equal(analyticsPolicyApproved,false);
  assert.deepEqual(analyticsConfig({production:true,id:"GTM-KP4VPD6Z"}),{containerId:""});
});
test("approved configuration is restricted to reviewed pages without private query",()=>{
  const base={approved:true,production:true,id:"GTM-KP4VPD6Z"};
  assert.equal(analyticsConfig(base).containerId,base.id);
  for(const options of [{path:"/app"},{path:"/billing/history"},{path:"/sign-in"},{path:"/sign-in",search:"?next=app"},{path:"/sign-in",search:"?next=billing&error=1"},{path:"/sign-in",search:"?next=app&error=1&error=account_not_linked"}])
    assert.equal(analyticsConfig({...base,...options}).containerId,base.id,JSON.stringify(options));
  for(const options of [{path:"/help/conversations"},{path:"/billing/checkout"},{path:"/billing/return"},{path:"/billing/return",search:"?session_id=cs_test_1"},{path:"/account/deleted"},{path:"/sign-in/confirm"},
    {path:"/app",search:"?card_setup=seti_1"},{path:"/sign-in",search:"?next=new-ticket&reference=1b4e28ba-2fa1-41d2-883f-0016d3cca427"},{path:"/sign-in",search:"?next=app&email=a@b.c"},{path:"/sign-in",search:"?next=app&next=billing"},
    {search:"?email=private"},{production:false},{id:"GTM-X<script>"}])
    assert.equal(analyticsConfig({...base,...options}).containerId,"",JSON.stringify(options));
  assert.equal(containerId("GTM-ABC123\n"),"");
});
test("events require active tracking and consent and accept no personal payload",()=>{
  const target={dataLayer:[]};let consent=false,active=false;
  const analytics=createAnalytics({target,hasConsent:()=>consent,isActive:()=>active});
  assert.equal(analytics.track("waitlist_joined"),false);
  active=true;assert.equal(analytics.track("waitlist_joined"),false);
  consent=true;assert.equal(analytics.track("waitlist_joined",{email:"private"}),true);
  assert.equal(analytics.track("purchase"),false);
  assert.equal(analytics.track("arbitrary"),false);
  assert.equal(analytics.track("login",{method:"google",email:"a@b.c"}),true);
  assert.equal(analytics.track("login",{method:"a@b.c"}),false);
  consent=false;assert.equal(analytics.track("login",{method:"google"}),false);
  assert.deepEqual(target.dataLayer,[{event:"waitlist_joined",event_params:null},{event_params:null},{event:"login",event_params:{method:"google"}}]);
});
test("runtime refuses other products and unreviewed valid-looking GTM containers",()=>{
  assert.equal(productionContainer,"GTM-KP4VPD6Z");
  assert.equal(productionContainerId(productionContainer),productionContainer);
  for(const id of ["","GTM-583CV4N8","GTM-OTHER123","GTM-ABC123\n",null]){
    assert.equal(productionContainerId(id),"");
  }
  const old=process.env.GTM_CONTAINER_ID;
  try {
    for(const id of ["GTM-583CV4N8","GTM-OTHER123","",productionContainer]){
      process.env.GTM_CONTAINER_ID=id;
      const expected=id===productionContainer?productionContainer:"";
      assert.equal(analyticsConfig({approved:true,production:true}).containerId,expected);
      const page=analyticsPage({approved:true,production:true,path:"/privacy.html"});
      assert.equal(page.preferences,Boolean(expected));
      assert.equal(page.load,false);
    }
  } finally {
    if(old===undefined)delete process.env.GTM_CONTAINER_ID;
    else process.env.GTM_CONTAINER_ID=old;
  }
});

test("browser events exactly match the GTM recipe and reject unlisted values",()=>{
  const mapped=buildPlan("G-ABC1234567").triggers.map(t=>t.customEventFilter[0].parameter[1].value).filter(e=>e!=="wefix_page_view");
  assert.deepEqual([...trackedEvents].sort(),mapped.sort());
  const target={dataLayer:[]};
  const analytics=createAnalytics({target,hasConsent:()=>true,isActive:()=>true});
  for(const name of ["page_view","wefix_page_view","upload_started","processing_completed","photo_downloaded","wefix_consent_withdrawn","__proto__","constructor"])
    assert.equal(analytics.track(name),false,name);
  for(const [name,params] of [["sign_up",{method:"facebook"}],["photo_selected",{file_type:"gif",size_band:"under_1mb"}],["language_switched",{language:"es-ES"}],
    ["photo_fix_requested",{fix_mode:"upscale",target_size:"8k",colorize:"no"}],["begin_checkout",{package_id:"small",currency:"eur",value:5,credits:10}],
    ["purchase",{package_id:"small",currency:"EUR",value:5,credits:10}],["purchase",{package_id:"small",currency:"EUR",value:5,credits:10,transaction_id:"cs_test_123"}],
    ["begin_checkout",{package_id:"Small Pack",currency:"EUR",value:5,credits:10}]])
    assert.equal(analytics.track(name,params),false,name);
  assert.deepEqual(target.dataLayer,[]);
  assert.equal(analytics.track("purchase",{package_id:"small",currency:"EUR",value:4.99,credits:10,transaction_id:"1b4e28ba-2fa1-41d2-883f-0016d3cca427",email:"x"}),true);
  assert.deepEqual(target.dataLayer,[{ecommerce:null},{event:"purchase",ecommerce:{currency:"EUR",value:4.99,transaction_id:"1b4e28ba-2fa1-41d2-883f-0016d3cca427",
    items:[{item_id:"small",item_name:"10 credits",item_category:"credits",price:4.99,quantity:1}]}}]);
});
test("checkout events wait in the tab outbox and are sent once by the next tracked page",()=>{
  const store=new Map(),storage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
  const purchase={package_id:"small",currency:"EUR",value:5,credits:10,transaction_id:"1b4e28ba-2fa1-41d2-883f-0016d3cca427"};
  assert.equal(queueEvent(storage,"begin_checkout",{...purchase,transaction_id:undefined},1000),true);
  assert.equal(queueEvent(storage,"purchase",purchase,2000),true);
  assert.equal(queueEvent(storage,"purchase",purchase,3000),true);
  assert.equal(queueEvent(storage,"purchase",{...purchase,email:"a"},3000),true);
  assert.equal(queueEvent(storage,"arbitrary",{},3000),false);
  assert(!JSON.stringify([...store.values()]).includes("email"),"only listed parameters are stored");
  const target={dataLayer:[]};
  const analytics=createAnalytics({target,hasConsent:()=>true,isActive:()=>true});
  assert.equal(drainOutbox(storage,analytics,4000),2);
  assert.deepEqual(target.dataLayer.filter(m=>m.event).map(m=>m.event),["begin_checkout","purchase"]);
  assert(!JSON.stringify(target.dataLayer).includes("email"));
  assert.equal(drainOutbox(storage,analytics,5000),0);
  queueEvent(storage,"checkout_cancelled",{},0);
  assert.equal(drainOutbox(storage,analytics,7*60*60*1000),0,"stale entries are dropped");
});
test("analytics failures do not interrupt customer interactions or queue retries",()=>{
  const target={dataLayer:[]};
  target.dataLayer.push=()=>{throw new Error("third-party failure")};
  const analytics=createAnalytics({target,hasConsent:()=>true,isActive:()=>true});
  assert.equal(analytics.track("waitlist_joined"),false);
  target.dataLayer=[];
  assert.deepEqual(target.dataLayer,[]);
  const broken=createAnalytics({target,hasConsent:()=>{throw new Error("storage blocked")},isActive:()=>true});
  assert.equal(broken.track("photo_tool_open_requested"),false);
  assert.deepEqual(target.dataLayer,[]);
});
