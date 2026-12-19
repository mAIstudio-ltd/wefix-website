// Bounce and complaint handling for account email (docs/transactional-email.md).
//
// SES publishes bounce and complaint events to an SNS topic, and SNS posts
// them to /api/email/ses-events. Every message must be signed by SNS for the
// topic in SES_EVENTS_TOPIC_ARN. A permanent bounce or a complaint adds the
// address to wefix_email_suppressions, stored only as a SHA-256 hash so the
// list holds no readable addresses and can outlive account deletion.
//
// Effect on sending: nothing goes to an address that hard-bounced. After a
// complaint ("mark as spam") only sign-in links, which the person asks for
// themselves, are still sent.
import {createHash,createVerify} from "node:crypto";

export async function migrateEmailSuppressions(db){
  await db.query(`CREATE TABLE IF NOT EXISTS wefix_email_suppressions (
    email_hash text PRIMARY KEY CHECK (email_hash ~ '^[a-f0-9]{64}$'),
    reason text NOT NULL CHECK (reason IN ('bounce','complaint')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now())`);
}

export const emailHash=email=>createHash("sha256").update(String(email).trim().toLowerCase()).digest("hex");

export async function suppressionReason(db,email){
  return (await db.query("SELECT reason FROM wefix_email_suppressions WHERE email_hash=$1",[emailHash(email)])).rows[0]?.reason||null;
}
async function suppress(db,email,reason){
  // A bounce outranks a complaint: once an address bounces, nothing is sent.
  await db.query(`INSERT INTO wefix_email_suppressions(email_hash,reason) VALUES($1,$2)
    ON CONFLICT(email_hash) DO UPDATE SET reason=CASE WHEN wefix_email_suppressions.reason='bounce' THEN 'bounce' ELSE EXCLUDED.reason END,updated_at=now()`,
    [emailHash(email),reason]);
}

// --- SES event content -------------------------------------------------------
// Accepts both SES event publishing (eventType) and identity notifications
// (notificationType). Transient and undetermined bounces are ignored.
export function suppressionsFrom(message){
  const type=message?.eventType||message?.notificationType;
  const list=(items)=>Array.isArray(items)?items.map(r=>r?.emailAddress).filter(a=>typeof a==="string"&&a.length<=254&&a.includes("@")):[];
  if(type==="Bounce"&&message.bounce?.bounceType==="Permanent")return list(message.bounce.bouncedRecipients).map(email=>({email,reason:"bounce"}));
  if(type==="Complaint")return list(message.complaint?.complainedRecipients).map(email=>({email,reason:"complaint"}));
  return [];
}

// --- SNS message signatures --------------------------------------------------
const TOPIC=/^arn:aws:sns:[a-z]{2}(?:-[a-z]+)+-\d:\d{12}:[A-Za-z0-9_-]{1,256}$/;
export const validTopicArn=arn=>typeof arn==="string"&&TOPIC.test(arn);
const snsUrl=(value,path)=>{
  try{
    const u=new URL(value);
    return u.protocol==="https:"&&/^sns\.[a-z0-9-]+\.amazonaws\.com$/.test(u.hostname)&&!u.port&&!u.username&&path.test(u.pathname)?u:null;
  }catch{return null;}
};
const FIELDS={
  Notification:["Message","MessageId","Subject","Timestamp","TopicArn","Type"],
  SubscriptionConfirmation:["Message","MessageId","SubscribeURL","Timestamp","Token","TopicArn","Type"],
  UnsubscribeConfirmation:["Message","MessageId","SubscribeURL","Timestamp","Token","TopicArn","Type"],
};
export function stringToSign(m){
  return FIELDS[m.Type].filter(k=>!(k==="Subject"&&m.Subject===undefined)).map(k=>k+"\n"+m[k]+"\n").join("");
}

export function snsVerifier({topicArn,fetchImpl=fetch}){
  const certs=new Map();
  async function cert(url){
    if(certs.has(url.href))return certs.get(url.href);
    const response=await fetchImpl(url.href,{redirect:"error",signal:AbortSignal.timeout(5000)});
    if(!response.ok)throw new Error("Certificate unavailable");
    const pem=await response.text();
    if(pem.length>16384||!pem.includes("BEGIN CERTIFICATE"))throw new Error("Invalid certificate");
    if(certs.size>20)certs.clear();
    certs.set(url.href,pem);
    return pem;
  }
  return async function verify(raw){
    let m;try{m=JSON.parse(raw);}catch{return null;}
    if(!m||typeof m!=="object"||!FIELDS[m.Type]||m.TopicArn!==topicArn)return null;
    if(FIELDS[m.Type].some(k=>k!=="Subject"&&typeof m[k]!=="string"))return null;
    const url=snsUrl(m.SigningCertURL,/^\/SimpleNotificationService-[A-Za-z0-9]+\.pem$/);
    const algorithm=m.SignatureVersion==="1"?"RSA-SHA1":m.SignatureVersion==="2"?"RSA-SHA256":null;
    if(!url||!algorithm||typeof m.Signature!=="string")return null;
    const verifier=createVerify(algorithm);verifier.update(stringToSign(m),"utf8");
    try{if(!verifier.verify(await cert(url),m.Signature,"base64"))return null;}catch{return null;}
    return m;
  };
}

export function registerSesEvents(app,{express,pool,topicArn,fetchImpl=fetch,verify=snsVerifier({topicArn,fetchImpl})}){
  app.post("/api/email/ses-events",express.text({type:()=>true,limit:"256kb"}),async(req,res)=>{
    res.set("Cache-Control","no-store");
    const m=typeof req.body==="string"?await verify(req.body):null;
    if(!m)return res.sendStatus(403);
    try{
      if(m.Type==="SubscriptionConfirmation"){
        const url=snsUrl(m.SubscribeURL,/^\/$/);
        if(!url||url.searchParams.get("Action")!=="ConfirmSubscription"||url.searchParams.get("TopicArn")!==topicArn)return res.sendStatus(400);
        const response=await fetchImpl(url.href,{redirect:"error",signal:AbortSignal.timeout(5000)});
        await response.body?.cancel().catch(()=>{});
        if(!response.ok)return res.sendStatus(502);
        console.log(JSON.stringify({event:"ses_events_subscribed"}));
      }else if(m.Type==="Notification"){
        let message;try{message=JSON.parse(m.Message);}catch{return res.sendStatus(204);}
        const found=suppressionsFrom(message);
        for(const {email,reason} of found)await suppress(pool,email,reason);
        if(found.length)console.log(JSON.stringify({event:"email_suppressed",reason:found[0].reason,count:found.length}));
      }
      res.sendStatus(204);
    }catch{
      console.error(JSON.stringify({event:"ses_events_error"}));
      res.sendStatus(503);
    }
  });
}
