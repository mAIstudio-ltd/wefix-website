import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {buildPlan,expectedContainer} from "../deploy/analytics/gtm-plan.mjs";
import {reviewExport} from "../deploy/analytics/review-gtm-export.mjs";
const measurement="G-ABC1234567";
const source=readFileSync(new URL("../deploy/analytics/consent-template.js",import.meta.url),"utf8");
function fixture(){
  const p=buildPlan(measurement);
  const triggers=p.triggers.map((t,i)=>({...t,triggerId:String(i+1)}));
  triggers.push({name:"WF - Withdrawal",type:"CUSTOM_EVENT",triggerId:String(p.triggers.length+1),customEventFilter:[{type:"EQUALS",parameter:[{type:"TEMPLATE",key:"arg0",value:"{{_event}}"},{type:"TEMPLATE",key:"arg1",value:"wefix_consent_withdrawn"}]}]});
  const tags=p.tags.map((t,i)=>({...t,tagId:String(i+1),...(i?{firingTriggerId:[String(i)],setupTag:[{tagName:p.tags[0].name,stopOnSetupFailure:true}]}:{})}));
  const n=p.tags.length;
  for(const [index,name,mode,ref] of [[n+1,"WF - Consent initialization","initialize","2147479572"],[n+2,"WF - Consent withdrawal","withdraw",String(p.triggers.length+1)]]){
    tags.push({name,tagId:String(index),type:"cvt_123_5",parameter:[{type:"TEMPLATE",key:"mode",value:mode}],firingTriggerId:[ref],consentSettings:{consentStatus:"NOT_NEEDED"}});
  }
  return {exportFormatVersion:2,containerVersion:{container:{publicId:expectedContainer,usageContext:["WEB"]},tag:tags,trigger:triggers,
    variable:p.variables.map((v,i)=>({...v,variableId:String(i+1)})),customTemplate:[{name:"WF - Consent",templateId:"5",templateData:"___INFO___\n{}\n___SANDBOXED_JS_FOR_WEB_TEMPLATE___\n"+source+"\n___WEB_PERMISSIONS___\n[]"}]}};
}
test("a synthetic exact recipe match still requires manual review, never publication",()=>{
  const result=reviewExport(fixture(),measurement,source);
  assert.deepEqual(result.findings,[]);
  assert.equal(result.result,"RECIPE_CHECKS_MATCH_MANUAL_REVIEW_REQUIRED");
  assert(result.manualReview.some(s=>s.includes("built-in trigger")));
});
test("rejects foreign destination, automatic events, weakened consent and extra executable entities",()=>{
  for(const mutate of [
    v=>v.container.publicId="GTM-583CV4N8",
    v=>v.container.tagIds=["AW-12345"],
    v=>v.tag.push({name:"unexpected",type:"html",tagId:"88"}),
    v=>v.tag[0].firingTriggerId=["2147479553"],
    v=>v.tag[1].consentSettings.consentStatus="notNeeded",
    v=>v.tag[1].setupTag[0].stopOnSetupFailure=false,
    v=>v.tag[1].firingTriggerId=["1","2"],
    v=>v.trigger[0].customEventFilter[0].type="MATCH_REGEX",
    v=>v.tag[1].parameter.push({type:"TEMPLATE",key:"user_id",value:"{{Email}}"}),
    v=>v.tag[0].parameter.find(p=>p.key==="configSettingsTable").list[0].map[1].value="true",
    v=>v.variable[0].parameter[0].value="email",
    v=>v.tag.at(-1).firingTriggerId=["1"],
    v=>v.customTemplate[0].templateData+="\n___SANDBOXED_JS_FOR_WEB_TEMPLATE___\nmalicious",
    v=>v.customTemplate[0].templateData=v.customTemplate[0].templateData.replace("getCookieValues","sendPixel"),
    v=>v.zone=[{}],
    v=>v.trigger.push({name:"unreviewed",triggerId:"99",type:"click"}),
    v=>v.tag[1].paused=true
  ]){
    const input=fixture();
    mutate(input.containerVersion);
    const report=reviewExport(input,measurement,source);
    assert(report.findings.length,"Mutation must require review");
    assert.equal(report.result,"DIFFERENCES_REQUIRE_REVIEW");
  }
});
test("untrusted export content is never evaluated or copied into findings",()=>{
  const input=fixture();
  input.containerVersion.tag.push({name:"secret-fixture-email@example.invalid",type:"html",parameter:[{key:"html",value:"throw new Error('must not run')"}]});
  assert(!JSON.stringify(reviewExport(input,measurement,source)).includes("secret-fixture-email"));
  assert.throws(()=>reviewExport({containerVersion:{}},measurement,source));
});

test("test exports never match the production audit by accident",()=>{
  const input=fixture(),container="GTM-TEST1234";
  input.containerVersion.container.publicId=container;
  assert(reviewExport(input,measurement,source).findings.length);
  const matched=reviewExport(input,measurement,source,{testContainer:container});
  assert.deepEqual(matched.findings,[]);
  assert.equal(matched.destinationScope,"isolated-test");
  input.containerVersion.container.publicId=expectedContainer;
  assert(reviewExport(input,measurement,source,{testContainer:container}).findings.length);
  assert.throws(()=>reviewExport(input,measurement,source,{testContainer:expectedContainer}));
});
