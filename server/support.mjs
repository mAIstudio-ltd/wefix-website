import {createHash,timingSafeEqual,randomUUID} from "node:crypto";
import {BASE,ACCOUNT,INBOX} from "./config.mjs";
import {Unavailable,NotFound,ProviderError,validId,text,items,jsonRequest} from "./provider.mjs";
export const topics=Object.freeze({access_or_sign_in:"Account and sign-in",photos_and_quality:"Photos and quality",orders_and_credits:"Jobs and credits",privacy_or_security:"Privacy and security",feedback_or_other:"Feedback and other issues"});
const tokenOK=t=>typeof t==="string" && /^[!-~]{16,512}$/.test(t);
export function admissionValue(token) {
  if(!tokenOK(token)) throw new Unavailable();
  return "v2:"+createHash("sha256").update(JSON.stringify(["wefix-customer-chatwoot-admission-v2",BASE,ACCOUNT,INBOX,token]),"ascii").digest("hex");
}
export function admitted(env=process.env) {
  const token=env.CHATWOOT_API_ACCESS_TOKEN, marker=env.MAI_SUPPORT_CREDENTIAL_ADMISSION;
  return env.CHATWOOT_BASE_URL===BASE && env.CHATWOOT_ACCOUNT_ID===String(ACCOUNT) && env.CHATWOOT_INBOX_ID===String(INBOX) &&
    tokenOK(token) && /^v2:[a-f0-9]{64}$/.test(marker||"") && timingSafeEqual(Buffer.from(marker),Buffer.from(admissionValue(token)));
}
export const identifier=(u,environment)=> (environment==="uat"?"wefix-uat-user:":"wefix-user:")+u.id;
const emailMatches=(c,u)=>typeof c?.email==="string" && c.email.toLowerCase()===u.email.toLowerCase();
const contactMatches=(c,u,environment)=>validId(c?.id) && c.identifier===identifier(u,environment) && c.blocked!==true && emailMatches(c,u);
export function matches(record,contact,user,environment) {
  return validId(record?.id) && record.account_id===ACCOUNT && record.inbox_id===INBOX &&
    record.meta?.sender?.id===contact.id && record.meta.sender.identifier===identifier(user,environment);
}
export function publicMessage(m,cid) {
  if(m?.private!==false || m.inbox_id!==INBOX || m.conversation_id!==cid ||
    m.content_type!=="text" || m.attachments?.length || !validId(m.id) || !text(m.content,16000).trim()) return null;
  const author=m.message_type===0||m.message_type==="incoming"?"customer":m.message_type===1||m.message_type==="outgoing"?"support":null;
  if(!author) return null;
  return {id:m.id,author,content:text(m.content,16000)};
}
function customerStatus(r,last) {
  return r.status==="resolved"?"Resolved":r.status==="pending"||last?.author==="support"?"Waiting for you":"Waiting for support";
}
function summary(r) {
  const messages=[r.last_non_activity_message,...(Array.isArray(r.messages)?r.messages:[])].map(m=>publicMessage(m,r.id)).filter(Boolean).sort((a,b)=>b.id-a.id);
  return {id:r.id,subject:text(r.additional_attributes?.wefix_subject,120)||"Support conversation #"+r.id,status:customerStatus(r,messages[0]),resolved:r.status==="resolved",preview:text(messages[0]?.content,180)};
}
const incoming=content=>({content,message_type:"incoming",private:false,content_type:"text",content_attributes:{}});
export class SupportClient {
  constructor(env=process.env,fetchImpl=fetch) {
    if(!admitted(env)) throw new Unavailable();
    this.environment=env.MAI_LOGS_ENVIRONMENT==="uat"?"uat":"production";
    this.token=env.CHATWOOT_API_ACCESS_TOKEN;this.fetchImpl=fetchImpl;this.deadline=Date.now()+20000;
  }
  request(path,method="GET",body) {
    if(Date.now()>this.deadline) throw new Unavailable();
    return jsonRequest(BASE+"/api/v1/accounts/"+ACCOUNT+path,{method,headers:{accept:"application/json",api_access_token:this.token,...(body?{"content-type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})},this.fetchImpl);
  }
  async find(user) {
    const raw=await this.request("/contacts/search?q="+encodeURIComponent(identifier(user,this.environment))+"&page=1&include_contact_inboxes=true");
    const found=items(raw,15).filter(c=>c.identifier===identifier(user,this.environment));
    if(found.length>1 || (!found.length && raw.meta?.has_more)) throw new Unavailable();
    if(!found.length) return null;
    if(!contactMatches(found[0],user,this.environment)) throw new Unavailable();
    return found[0];
  }
  // Account deletion: remove this site's help desk contact for the user (the
  // identifier is unique to our user id), which also removes their
  // conversations. Confirms by searching again rather than trusting the reply.
  async contactsFor(userId) {
    const id=identifier({id:userId},this.environment);
    const raw=await this.request("/contacts/search?q="+encodeURIComponent(id)+"&page=1");
    const found=items(raw,15).filter(c=>c?.identifier===id);
    if(!found.length && raw?.meta?.has_more) throw new Unavailable();
    if(found.some(c=>!validId(c.id))) throw new Unavailable();
    return found;
  }
  async eraseContact(userId) {
    const found=await this.contactsFor(userId);
    if(!found.length) return "no_data_verified";
    for(const c of found){try{await this.request("/contacts/"+c.id,"DELETE");}catch{/* verified below */}}
    if((await this.contactsFor(userId)).length) throw new Unavailable();
    return "erased";
  }
  source(contact) {
    if(!Array.isArray(contact.contact_inboxes)) throw new Unavailable();
    const found=contact.contact_inboxes.filter(b=>b?.inbox?.id===INBOX);
    if(found.length>1) throw new Unavailable();
    if(!found.length) return null;
    if(typeof found[0].source_id!=="string" || !found[0].source_id || found[0].source_id.length>255) throw new Unavailable();
    return found[0].source_id;
  }
  async ensure(user) {
    let c=await this.find(user);
    if(!c) {
      try {
        const raw=await this.request("/contacts","POST",{inbox_id:INBOX,identifier:identifier(user,this.environment),name:text(user.name,120)||"WeFix customer",email:user.email,additional_attributes:{wefix_source:"help-centre",wefix_environment:this.environment}});
        c=raw?.payload?.contact;
      } catch(e) {if(!(e instanceof ProviderError)||e.status!==422)throw e;c=await this.find(user);}
    }
    if(!contactMatches(c,user,this.environment)) throw new Unavailable();
    let source=this.source(c);
    if(!source) {
      try {
        const binding=await this.request("/contacts/"+c.id+"/contact_inboxes","POST",{inbox_id:INBOX,source_id:randomUUID()});
        source=this.source({contact_inboxes:[binding]});
      } catch(e) {if(!(e instanceof ProviderError)||e.status!==422)throw e;c=await this.find(user);source=c?this.source(c):null;}
    }
    if(!source) throw new Unavailable();
    return {contact:c,source};
  }
  async records(user,cid) {
    const contact=await this.find(user);
    if(!contact || !this.source(contact)) return [];
    try {
      const raw=await this.request("/contacts/"+contact.id+"/conversations"+(cid?"?conversation_id="+cid:""));
      return items(raw,cid?3:25).filter(r=>matches(r,contact,user,this.environment));
    } catch(e) {if(cid && e instanceof ProviderError && e.status===404)return [];throw e;}
  }
  async owned(user,cid) {
    if(!validId(cid))throw new NotFound();
    const records=(await this.records(user,cid)).filter(r=>r.id===cid);
    if(records.length!==1)throw new NotFound();
    return records[0];
  }
  async list(user) {return (await this.records(user)).map(summary);}
  async create(user,subject,topic,message) {
    const {contact,source}=await this.ensure(user);
    const raw=await this.request("/conversations","POST",{source_id:source,inbox_id:INBOX,contact_id:contact.id,status:"open",additional_attributes:{wefix_source:"help-centre",wefix_subject:this.environment==="uat"?"[UAT] "+subject:subject,wefix_topic:topic,wefix_environment:this.environment},custom_attributes:{},message:incoming(this.environment==="uat"?"[WeFix UAT test ticket]\n"+message:message)});
    if(!matches(raw,contact,user,this.environment))throw new Unavailable();
    return raw.id;
  }
  async thread(user,cid,before) {
    const r=await this.owned(user,cid);
    if(before!==undefined&&!validId(before))throw new NotFound();
    const raw=items(await this.request("/conversations/"+cid+"/messages?filter_internal_messages=true"+(before?"&before="+before:"")),20);
    const messages=raw.map(m=>publicMessage(m,cid)).filter(Boolean).sort((a,b)=>a.id-b.id);
    let older=null;
    if(raw.length===20) {
      const ids=raw.map(m=>m.id);
      if(ids.some(id=>!validId(id)||(before&&id>=before))||new Set(ids).size!==ids.length||
        raw.some(m=>m.inbox_id!==INBOX||m.conversation_id!==cid))throw new Unavailable();
      older=Math.min(...ids);
    }
    return {...summary(r),status:!before&&messages.length?customerStatus(r,messages.at(-1)):summary(r).status,messages,older};
  }
  async reply(user,cid,message) {
    const r=await this.owned(user,cid);if(r.status==="resolved")throw new NotFound();
    await this.request("/conversations/"+cid+"/messages","POST",incoming(message));
  }
  async status(user,cid,status) {
    if(!["open","resolved"].includes(status))throw new NotFound();
    await this.owned(user,cid);
    await this.request("/conversations/"+cid+"/toggle_status","POST",{status});
  }
}
