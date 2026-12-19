import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {generateKeyPairSync,createPublicKey,verify} from "node:crypto";
import {signinProviders,appleClientSecret,applePrivateKey,MICROSOFT_CONSUMER_TENANT} from "../server/signin-providers.mjs";
import {signIn} from "../server/ui.mjs";
import {identitySubject,linkedAlert} from "../server/auth.mjs";

const {privateKey}=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
const p8=privateKey.export({type:"pkcs8",format:"pem"});
const oneLine=p8.replace(/-----[^-]+-----/g,"").replace(/\s+/g,"");
const base={GOOGLE_CLIENT_ID:"x.apps.googleusercontent.com",GOOGLE_CLIENT_SECRET:"google-secret-fixture"};
const apple={APPLE_CLIENT_ID:"pics.wefix.signin",APPLE_TEAM_ID:"ABCDE12345",APPLE_KEY_ID:"KEY1234567",APPLE_PRIVATE_KEY:oneLine};
const microsoft={MICROSOFT_CLIENT_ID:"0f8fad5b-d9cb-469f-a165-70867728950e",MICROSOFT_CLIENT_SECRET:"ms~secret.fixture_value"};

test("only Google is offered until another provider is fully configured",()=>{
  assert.deepEqual(signinProviders(base).enabled,["google"]);
  assert.deepEqual(signinProviders({...base,...apple,...microsoft}).enabled,["google","apple","microsoft"]);
  assert.deepEqual(signinProviders({...base,...microsoft}).enabled,["google","microsoft"]);
  assert.throws(()=>signinProviders({...base,APPLE_CLIENT_ID:"pics.wefix.signin"}),/partly configured/);
  assert.throws(()=>signinProviders({...base,MICROSOFT_CLIENT_SECRET:"x"}),/partly configured/);
  assert.throws(()=>signinProviders({...base,...apple,APPLE_TEAM_ID:"short"}),/team or key/);
  assert.throws(()=>signinProviders({...base,...microsoft,MICROSOFT_CLIENT_ID:"not-a-guid"}),/client ID/);
});

test("Apple client secret is a valid ES256 JWT for Apple, refreshed daily",()=>{
  let now=Date.UTC(2026,11,19);
  const {providers}=signinProviders({...base,...apple},()=>now);
  const first=providers.apple.clientSecret;
  assert.equal(providers.apple.clientSecret,first);
  const [h,p,s]=first.split(".");
  const header=JSON.parse(Buffer.from(h,"base64url")),claims=JSON.parse(Buffer.from(p,"base64url"));
  assert.deepEqual(header,{alg:"ES256",kid:"KEY1234567",typ:"JWT"});
  assert.equal(claims.iss,"ABCDE12345");assert.equal(claims.sub,"pics.wefix.signin");assert.equal(claims.aud,"https://appleid.apple.com");
  assert.ok(claims.exp-claims.iat<=60*60*24*180);
  assert.ok(verify("sha256",Buffer.from(h+"."+p),{key:createPublicKey(privateKey),dsaEncoding:"ieee-p1363"},Buffer.from(s,"base64url")));
  now+=25*60*60*1000;
  assert.notEqual(providers.apple.clientSecret,first);
  assert.ok(applePrivateKey(p8));
  assert.throws(()=>applePrivateKey("not a key!"));
  const rsa=generateKeyPairSync("rsa",{modulusLength:2048}).privateKey.export({type:"pkcs8",format:"pem"});
  assert.throws(()=>applePrivateKey(rsa),/Invalid Apple private key/);
  assert.equal(appleClientSecret({teamId:"T",keyId:"K",clientId:"C",key:privateKey}).split(".").length,3);
});

test("Microsoft is limited to personal accounts and Apple trusts only verified email",()=>{
  const {providers}=signinProviders({...base,...apple,...microsoft});
  assert.equal(providers.microsoft.tenantId,"consumers");
  assert.equal(providers.microsoft.disableProfilePhoto,true);
  assert.equal(providers.microsoft.mapProfileToUser({tid:MICROSOFT_CONSUMER_TENANT,email:"a@outlook.com"}).emailVerified,true);
  assert.equal(providers.microsoft.mapProfileToUser({tid:"72f988bf-86f1-41af-91ab-2d7cd011db47",email:"a@corp.example"}).emailVerified,false);
  assert.equal(providers.microsoft.mapProfileToUser({tid:MICROSOFT_CONSUMER_TENANT}).emailVerified,false);
  assert.equal(providers.apple.mapProfileToUser({email_verified:"true"}).emailVerified,true);
  assert.equal(providers.apple.mapProfileToUser({email_verified:false}).emailVerified,false);
});

test("sign-in page lists the enabled providers and explains an unlinked email",()=>{
  const html=signIn(false,false,false,"",true,["google","apple","microsoft"]);
  for(const p of ["google","apple","microsoft"])assert.match(html,new RegExp('data-signin-provider="'+p+'" data-app-signin'));
  assert.match(html,/Continue with Apple/);assert.match(html,/Continue with Microsoft/);
  assert.doesNotMatch(signIn(),/data-signin-provider="apple"/);
  assert.match(signIn("notLinked"),/already has a WeFix account/);
  assert.match(signIn("failed"),/did not complete/);
});

test("browser refuses a sign-in URL that is not the chosen provider's",async()=>{
  const code=readFileSync(new URL("../js/auth.js",import.meta.url),"utf8");
  for(const [provider,url,ok] of [
    ["apple","https://appleid.apple.com/auth/authorize?x",true],
    ["microsoft","https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize",true],
    ["apple","https://accounts.google.com/o/oauth2",false],
    ["microsoft","https://evil.invalid/",false],
  ]){
    let handler,body,assigned=null;
    const status={textContent:""};
    const button={hasAttribute:()=>false,getAttribute:k=>k==="data-signin-provider"?provider:null,disabled:false};
    vm.runInNewContext(code,{document:{addEventListener:(_,fn)=>handler=fn,getElementById:()=>status},fetch:async(_,init)=>{body=JSON.parse(init.body);return {ok:true,json:async()=>({url})};},URL,location:{assign:u=>assigned=u}});
    await handler({target:{closest:()=>button}});
    assert.equal(body.provider,provider);
    assert.equal(assigned!==null,ok);
  }
  let called=false,handler;
  vm.runInNewContext(code,{document:{addEventListener:(_,fn)=>handler=fn},fetch:async()=>{called=true;},URL,location:{assign:()=>{}}});
  await handler({target:{closest:()=>({hasAttribute:()=>false,getAttribute:()=>"github"})}});
  assert.equal(called,false);
});

function fakeDb(accounts){
  const subjects=new Map();
  return {subjects,async query(sql,params){
    if(sql.startsWith("SELECT subject"))return {rows:subjects.has(params[0])?[{subject:subjects.get(params[0])}]:[]};
    if(sql.startsWith("INSERT INTO wefix_identity_subjects")){
      if(!subjects.has(params[0])&&![...subjects.values()].includes(params[1]))subjects.set(params[0],params[1]);
      return {rows:[]};
    }
    if(sql.includes('FROM "account"'))return {rows:accounts[params[0]]||[]};
    throw new Error("unexpected "+sql);
  }};
}
const uid="11111111-2222-4333-8444-555555555555";
test("processing identity is fixed at first visit and survives linking another provider",async()=>{
  const accounts={[uid]:[{providerId:"google",accountId:"1234567890"}]};
  const db=fakeDb(accounts);
  assert.equal(await identitySubject(db,uid),"1234567890");
  accounts[uid].push({providerId:"apple",accountId:"001.abc"});
  assert.equal(await identitySubject(db,uid),"1234567890");
  // Started with Apple, later linked Google: stays a WeFix mailbox identity.
  const appleFirst={[uid]:[{providerId:"apple",accountId:"001.abc"},{providerId:"google",accountId:"999"}]};
  assert.equal(await identitySubject(fakeDb(appleFirst),uid),"email:"+uid);
  assert.equal(await identitySubject(fakeDb({[uid]:[{providerId:"microsoft",accountId:"m"}]}),uid),"email:"+uid);
  assert.equal(await identitySubject(fakeDb({[uid]:[{providerId:"google",accountId:"a"},{providerId:"google",accountId:"b"}]}),uid),null);
  assert.equal(await identitySubject(fakeDb({}),"not-a-uuid"),null);
});

test("a security alert goes out only when a sign-in method is added to an existing account",async()=>{
  const db=(createdAt,others)=>({query:async sql=>sql.includes('FROM "user"')?{rows:[{email:"a@example.com",createdAt}]}:{rows:[{n:others}]}});
  const sent=[];const send=async(...args)=>{sent.push(args);};
  const account={id:"acc2",userId:"u1",providerId:"apple"};
  const now=new Date(),old=new Date(Date.now()-3600000);
  assert.equal(await linkedAlert(db(now,0),account,"en",send),false,"first method at sign-up");
  assert.equal(await linkedAlert(db(now,1),account,"es",send),true,"second method during the same visit");
  assert.equal(await linkedAlert(db(old,0),account,"en",send),true,"first provider on an older email-only account");
  assert.deepEqual(sent,[["a@example.com","es","apple"],["a@example.com","en","apple"]]);
  assert.equal(await linkedAlert({query:async()=>{throw Error("db down");}},account,"en",send),false);
});
