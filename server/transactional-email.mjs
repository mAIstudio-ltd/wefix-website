// Account email (sign-in links, welcome, new sign-in method alert, deletion
// notice) through Amazon SES.
// See docs/transactional-email.md for the AWS setup.
//
// Email is on only when all of SES_REGION, SES_ACCESS_KEY_ID,
// SES_SECRET_ACCESS_KEY and EMAIL_FROM are set; a partial set stops start-up.
// Requests use the SES v2 API, signed with AWS Signature Version 4, so no AWS
// SDK is needed. Text comes from the "email" section of the language files.
import {createHash,createHmac} from "node:crypto";
import {translate,localizedPath,DEFAULT_LOCALE,isLocale} from "./i18n.mjs";
import {origin} from "./config.mjs";

const KEYS=["SES_REGION","SES_ACCESS_KEY_ID","SES_SECRET_ACCESS_KEY","EMAIL_FROM"];
const ADDRESS=/^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/;

export function emailConfig(env=process.env){
  const set=KEYS.filter(k=>env[k]?.trim());
  if(!set.length)return null;
  if(set.length!==KEYS.length)throw new Error("Transactional email is partly configured");
  const [region,accessKeyId,secretAccessKey,from]=KEYS.map(k=>env[k].trim());
  if(!/^[a-z]{2}(?:-[a-z]+)+-\d$/.test(region))throw new Error("Invalid SES_REGION");
  if(!/^(?:AKIA|ASIA)[A-Z0-9]{16}$/.test(accessKeyId))throw new Error("Invalid SES_ACCESS_KEY_ID");
  if(!/^[A-Za-z0-9/+=]{40}$/.test(secretAccessKey))throw new Error("Invalid SES_SECRET_ACCESS_KEY");
  // A bare address on wefix.pics; messages show it as "WeFix <address>".
  if(from.length>254||!ADDRESS.test(from)||!/@(?:[a-z0-9-]+\.)*wefix\.pics$/i.test(from))throw new Error("Invalid EMAIL_FROM");
  return Object.freeze({region,accessKeyId,secretAccessKey,from:"WeFix <"+from+">"});
}

const config=emailConfig();
export function transactionalEmailAvailable(){return config!==null;}

// --- AWS Signature Version 4 -------------------------------------------------
const sha256=v=>createHash("sha256").update(v).digest("hex");
const hmac=(key,v)=>createHmac("sha256",key).update(v).digest();
export function signRequest({region,accessKeyId,secretAccessKey},{host,path,body,now=new Date()}){
  const amzDate=now.toISOString().replace(/[-:]/g,"").replace(/\.\d{3}/,"");
  const day=amzDate.slice(0,8),scope=day+"/"+region+"/ses/aws4_request";
  const headers={"content-type":"application/json","host":host,"x-amz-content-sha256":sha256(body),"x-amz-date":amzDate};
  const names=Object.keys(headers).sort();
  const canonical=["POST",path,"",...names.map(n=>n+":"+headers[n]),"",names.join(";"),headers["x-amz-content-sha256"]].join("\n");
  const toSign=["AWS4-HMAC-SHA256",amzDate,scope,sha256(canonical)].join("\n");
  const key=hmac(hmac(hmac(hmac("AWS4"+secretAccessKey,day),region),"ses"),"aws4_request");
  const signature=createHmac("sha256",key).update(toSign).digest("hex");
  return {...headers,authorization:"AWS4-HMAC-SHA256 Credential="+accessKeyId+"/"+scope+", SignedHeaders="+names.join(";")+", Signature="+signature};
}

export async function sendEmail({to,subject,html,text},{cfg=config,fetchImpl=fetch}={}){
  if(!cfg)throw new Error("Transactional email delivery not configured");
  if(typeof to!=="string"||to.length>254||!ADDRESS.test(to))throw new Error("Invalid recipient");
  const host="email."+cfg.region+".amazonaws.com",path="/v2/email/outbound-emails";
  const body=JSON.stringify({FromEmailAddress:cfg.from,Destination:{ToAddresses:[to]},
    Content:{Simple:{Subject:{Data:subject,Charset:"UTF-8"},Body:{Text:{Data:text,Charset:"UTF-8"},Html:{Data:html,Charset:"UTF-8"}}}}});
  let response;
  try{response=await fetchImpl("https://"+host+path,{method:"POST",redirect:"error",headers:signRequest(cfg,{host,path,body}),body,signal:AbortSignal.timeout(10000)});}
  catch{throw new Error("Email provider unreachable");}
  if(!response.ok){await response.body?.cancel().catch(()=>{});throw new Error("Email provider refused the message ("+response.status+")");}
  await response.body?.cancel().catch(()=>{});
}

// --- Messages ------------------------------------------------------------------
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const lang=locale=>isLocale(locale)?locale:DEFAULT_LOCALE;
const link=(locale,path)=>origin+localizedPath(locale,path);

// One simple layout for every message: heading, paragraphs, and an optional
// button after the first paragraph.
export function renderMessage(locale,{subject,heading,paragraphs,button}){
  const l=lang(locale),footer=translate(l,"email.footer");
  const cta=button?'<p style="margin:24px 0"><a href="'+esc(button.url)+'" style="background:#1f6feb;color:#fff;padding:12px 20px;border-radius:6px;text-decoration:none;font-weight:600;display:inline-block">'+esc(button.label)+"</a></p>":"";
  const html='<!DOCTYPE html><html lang="'+l+'"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>'+esc(subject)+"</title></head>"+
    '<body style="margin:0;padding:24px;background:#f5f6f8;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1d2330">'+
    '<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:8px;padding:32px">'+
    '<h1 style="font-size:22px;margin:0 0 16px">'+esc(heading)+"</h1>"+
    paragraphs.map((p,i)=>'<p style="font-size:16px;line-height:1.5;margin:0 0 12px">'+esc(p)+"</p>"+(i===0?cta:"")).join("")+
    '<p style="font-size:13px;color:#6b7280;margin:24px 0 0">'+esc(footer)+"</p></div></body></html>";
  // Plain-text part: the button becomes a labelled link after the first paragraph.
  const lines=paragraphs.flatMap((p,i)=>i===0&&button?[p,"",button.label+": "+button.url,""]:[p,""]);
  const text=[heading,"",...lines,"--",footer].join("\n");
  return {subject,html,text};
}

export function signinMessage(locale,token){
  const l=lang(locale),k=key=>translate(l,"email.signin."+key);
  const url=link(l,"/sign-in/confirm")+"#"+token;
  return renderMessage(l,{subject:k("subject"),heading:k("heading"),button:{label:k("button"),url},
    paragraphs:[k("body"),k("fallback")+" "+url,translate(l,"email.ignore")]});
}
export function welcomeMessage(locale){
  const l=lang(locale),k=(key,v)=>translate(l,"email.welcome."+key,v);
  return renderMessage(l,{subject:k("subject"),heading:k("heading"),button:{label:k("button"),url:link(l,"/app")},
    paragraphs:[k("body"),k("help",{help:link(l,"/help")})]});
}
export function deletionMessage(locale){
  const l=lang(locale),k=(key,v)=>translate(l,"email.deletion."+key,v);
  return renderMessage(l,{subject:k("subject"),heading:k("heading"),paragraphs:[k("body"),k("after"),k("notYou",{help:link(l,"/help")})]});
}

const PROVIDERS={google:"Google",apple:"Apple",microsoft:"Microsoft"};
export function linkedMessage(locale,provider,email){
  const l=lang(locale),k=(key,v)=>translate(l,"email.linked."+key,v);
  return renderMessage(l,{subject:k("subject"),heading:k("heading"),
    paragraphs:[k("body",{provider:PROVIDERS[provider]||provider,email}),k("ok"),k("notYou",{help:link(l,"/help")})]});
}

// The sign-in link must arrive, so a failure reaches the caller. Welcome and
// deletion notices are courtesy messages: a failure is logged, never thrown.
// Addresses that bounced or complained (server/email-suppression.mjs). If the
// lookup fails the message is still sent; SES's own suppression list remains.
let suppressionCheck=async()=>null;
export function useSuppressionCheck(fn){suppressionCheck=fn;}
const suppression=async email=>{try{return await suppressionCheck(email);}catch{return null;}};

export async function sendSigninLink(email,token,locale){
  if(await suppression(email)==="bounce")throw new Error("Address suppressed after a bounce");
  await sendEmail({to:email,...signinMessage(locale,token)});
}
async function courtesy(kind,email,message){
  if(!config)return;
  if(await suppression(email)){console.log(JSON.stringify({event:"email_skipped_suppressed",kind}));return;}
  try{await sendEmail({to:email,...message});}
  catch{console.error(JSON.stringify({event:"email_send_failed",kind}));}
}
export const sendWelcome=(email,locale)=>courtesy("welcome",email,welcomeMessage(locale));
export const sendLinkedAlert=(email,locale,provider)=>courtesy("linked",email,linkedMessage(locale,provider,email));
export const sendDeletionNotice=(email,locale)=>courtesy("deletion",email,deletionMessage(locale));
