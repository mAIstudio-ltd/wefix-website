import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {emailConfig,signRequest,sendEmail,signinMessage,welcomeMessage,deletionMessage,linkedMessage,useSuppressionCheck,sendSigninLink} from "../server/transactional-email.mjs";

const ses={SES_REGION:"eu-west-1",SES_ACCESS_KEY_ID:"AKIAIOSFODNN7EXAMPLE",SES_SECRET_ACCESS_KEY:"wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",EMAIL_FROM:"no-reply@wefix.pics"};
const token="A".repeat(43);

test("email is off until all four SES settings are set, and settings are checked",()=>{
  assert.equal(emailConfig({}),null);
  assert.equal(emailConfig(ses).from,"WeFix <no-reply@wefix.pics>");
  assert.equal(emailConfig({...ses,EMAIL_FROM:"hello@mail.wefix.pics"}).from,"WeFix <hello@mail.wefix.pics>");
  assert.throws(()=>emailConfig({SES_REGION:"eu-west-1"}),/partly configured/);
  assert.throws(()=>emailConfig({...ses,SES_REGION:"ireland"}),/SES_REGION/);
  assert.throws(()=>emailConfig({...ses,SES_ACCESS_KEY_ID:"nope"}),/SES_ACCESS_KEY_ID/);
  assert.throws(()=>emailConfig({...ses,SES_SECRET_ACCESS_KEY:"short"}),/SES_SECRET_ACCESS_KEY/);
  for(const from of ["no-reply@hokime.app","no-reply@wefix.pics.evil.com","WeFix <no-reply@wefix.pics>"])
    assert.throws(()=>emailConfig({...ses,EMAIL_FROM:from}),/EMAIL_FROM/);
});

test("requests are signed exactly as the AWS SDK signs them",()=>{
  // Reference signature produced by botocore's SigV4Auth for the same request.
  const headers=signRequest({region:"eu-west-1",accessKeyId:ses.SES_ACCESS_KEY_ID,secretAccessKey:ses.SES_SECRET_ACCESS_KEY},
    {host:"email.eu-west-1.amazonaws.com",path:"/v2/email/outbound-emails",body:'{"hello":"world"}',now:new Date("2026-12-19T18:06:42Z")});
  assert.equal(headers["x-amz-date"],"20261219T180642Z");
  assert.equal(headers.authorization,"AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20261219/eu-west-1/ses/aws4_request, "+
    "SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=a7d39eb841148e00599b3ce51f8ed53fc97b41322ef863332f5569f1545c465a");
});

test("a message goes to the SES v2 API in the configured region",async()=>{
  let call;
  const fetchImpl=async(url,init)=>{call={url,init};return new Response("{}",{status:200});};
  await sendEmail({to:"person@example.com",...signinMessage("en",token)},{cfg:emailConfig(ses),fetchImpl});
  assert.equal(call.url,"https://email.eu-west-1.amazonaws.com/v2/email/outbound-emails");
  assert.equal(call.init.redirect,"error");
  const body=JSON.parse(call.init.body);
  assert.equal(body.FromEmailAddress,"WeFix <no-reply@wefix.pics>");
  assert.deepEqual(body.Destination,{ToAddresses:["person@example.com"]});
  assert.equal(body.Content.Simple.Subject.Data,"Your WeFix sign-in link");
  await assert.rejects(sendEmail({to:"person@example.com",...welcomeMessage("en")},{cfg:emailConfig(ses),fetchImpl:async()=>new Response("",{status:400})}),/refused/);
  await assert.rejects(sendEmail({to:"not an address",...welcomeMessage("en")},{cfg:emailConfig(ses),fetchImpl}),/recipient/);
  await assert.rejects(sendEmail({to:"person@example.com",...welcomeMessage("en")},{cfg:null,fetchImpl}),/not configured/);
});

test("sign-in link keeps the visitor's language and carries the token only in the fragment",()=>{
  const en=signinMessage("en",token),es=signinMessage("es",token);
  assert.match(en.text,/\/sign-in\/confirm#A{43}/);
  assert.doesNotMatch(en.text,/\/es\//);
  assert.match(es.text,/\/es\/sign-in\/confirm#A{43}/);
  assert.equal(es.subject,"Tu enlace para iniciar sesión en WeFix");
  assert.match(es.html,/<html lang="es">/);
  assert.equal(signinMessage("fr",token).subject,en.subject);
});

test("messages escape text and have plain-text and HTML parts in both languages",()=>{
  for(const locale of ["en","es"])for(const m of [signinMessage(locale,token),welcomeMessage(locale),deletionMessage(locale),linkedMessage(locale,"apple","a<b>@example.com")]){
    assert.ok(m.subject&&m.text&&m.html);
    assert.doesNotMatch(m.subject+m.text,/email\.\w+\./,"no missing translation keys");
    assert.doesNotMatch(m.html,/<script/i);
  }
});

test("new sign-in method alert names the provider and escapes the address",()=>{
  const m=linkedMessage("es","microsoft","a<b>@example.com");
  assert.match(m.text,/Microsoft/);
  assert.match(m.html,/a&lt;b&gt;@example\.com/);
});

test("both language files have the same email keys",()=>{
  const keys=(o,p="")=>Object.entries(o).flatMap(([k,v])=>typeof v==="object"?keys(v,p+k+"."):[p+k]).sort();
  const read=f=>JSON.parse(readFileSync(new URL("../locales/"+f,import.meta.url),"utf8")).email;
  assert.deepEqual(keys(read("es.json")),keys(read("en.json")));
});

test("no sign-in link goes to an address that hard-bounced",async()=>{
  useSuppressionCheck(async()=>"bounce");
  await assert.rejects(sendSigninLink("gone@example.com",token,"en"),/suppressed/);
  useSuppressionCheck(async()=>null);
});
