import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createSign} from "node:crypto";
import express from "express";
import {suppressionsFrom,snsVerifier,stringToSign,validTopicArn,emailHash,registerSesEvents} from "../server/email-suppression.mjs";

// Self-signed test certificate and key: test-only, never trusted by AWS.
const cert=readFileSync(new URL("./fixtures/sns-test-cert.pem",import.meta.url),"utf8");
const key=readFileSync(new URL("./fixtures/sns-test-key.pem",import.meta.url),"utf8");
const topicArn="arn:aws:sns:eu-west-1:123456789012:wefix-ses-events";
const certUrl="https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-abc123.pem";
const signed=(m,version="2")=>{
  const s=createSign(version==="1"?"RSA-SHA1":"RSA-SHA256");s.update(stringToSign(m));
  return JSON.stringify({...m,SignatureVersion:version,SigningCertURL:certUrl,Signature:s.sign(key,"base64")});
};
const notification=message=>({Type:"Notification",MessageId:"m1",TopicArn:topicArn,Timestamp:"2026-12-19T19:00:00.000Z",Message:JSON.stringify(message)});
const fetchCert=async url=>{assert.equal(url,certUrl);return new Response(cert);};

test("permanent bounces and complaints are suppressed; transient bounces are not",()=>{
  assert.deepEqual(suppressionsFrom({eventType:"Bounce",bounce:{bounceType:"Permanent",bouncedRecipients:[{emailAddress:"gone@example.com"}]}}),[{email:"gone@example.com",reason:"bounce"}]);
  assert.deepEqual(suppressionsFrom({notificationType:"Complaint",complaint:{complainedRecipients:[{emailAddress:"spam@example.com"}]}}),[{email:"spam@example.com",reason:"complaint"}]);
  assert.deepEqual(suppressionsFrom({eventType:"Bounce",bounce:{bounceType:"Transient",bouncedRecipients:[{emailAddress:"full@example.com"}]}}),[]);
  assert.deepEqual(suppressionsFrom({eventType:"Delivery"}),[]);
  assert.equal(emailHash(" Gone@Example.com "),emailHash("gone@example.com"));
  assert.match(emailHash("a@b.c"),/^[a-f0-9]{64}$/);
});

test("only messages signed by SNS for our topic are accepted",async()=>{
  const verify=snsVerifier({topicArn,fetchImpl:fetchCert});
  const m=notification({eventType:"Complaint"});
  assert.equal((await verify(signed(m))).MessageId,"m1");
  assert.equal((await verify(signed(m,"1"))).MessageId,"m1");
  assert.equal(await verify(signed({...m,TopicArn:topicArn.replace("wefix","other")})),null,"other topic");
  const tampered=JSON.parse(signed(m));tampered.Message="{}";
  assert.equal(await verify(JSON.stringify(tampered)),null,"changed after signing");
  for(const url of ["https://evil.example/SimpleNotificationService-a.pem","http://sns.eu-west-1.amazonaws.com/SimpleNotificationService-a.pem","https://sns.eu-west-1.amazonaws.com/other.pem"]){
    const bad=JSON.parse(signed(m));bad.SigningCertURL=url;
    assert.equal(await verify(JSON.stringify(bad)),null,url);
  }
  assert.equal(await verify("not json"),null);
  assert.ok(validTopicArn(topicArn));
  assert.equal(validTopicArn("arn:aws:sns:eu-west-1:1:x"),false);
});

test("the endpoint confirms the subscription and records suppressions",async()=>{
  const rows=[];const fetched=[];
  const pool={query:async(sql,args)=>{rows.push(args);return {rowCount:1};}};
  const fetchImpl=async url=>{fetched.push(url);return url===certUrl?new Response(cert):new Response("ok");};
  const app=express();registerSesEvents(app,{express,pool,topicArn,fetchImpl});
  const server=app.listen(0);const base="http://127.0.0.1:"+server.address().port+"/api/email/ses-events";
  try{
    const post=body=>fetch(base,{method:"POST",headers:{"content-type":"text/plain; charset=UTF-8"},body});
    const subscribe="https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn="+encodeURIComponent(topicArn)+"&Token=t";
    assert.equal((await post(signed({Type:"SubscriptionConfirmation",MessageId:"s1",TopicArn:topicArn,Timestamp:"2026-12-19T19:00:00.000Z",Message:"confirm",Token:"t",SubscribeURL:subscribe}))).status,204);
    assert.ok(fetched.includes(subscribe));
    assert.equal((await post(signed(notification({eventType:"Bounce",bounce:{bounceType:"Permanent",bouncedRecipients:[{emailAddress:"Gone@Example.com"}]}})))).status,204);
    assert.deepEqual(rows,[[emailHash("gone@example.com"),"bounce"]]);
    assert.equal((await post("{}")).status,403);
  }finally{server.close();}
});
