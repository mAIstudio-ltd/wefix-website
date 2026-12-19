import {pagination,historyQuery} from "./history-pagination.js";
import {tr,intlLocale} from "./i18n-strings.js";
export const purchaseStates=Object.freeze({
  pending:{label:tr("history.notVerified","Payment not yet verified"),detail:tr("history.checkExisting","Check the existing purchase before paying again."),refresh:true,receipt:false},
  paid:{label:tr("history.received","Payment received — adding credits"),detail:tr("history.autoAllocated","Your credits will be allocated automatically. You do not need to pay again."),refresh:true,receipt:true},
  fulfilled:{label:tr("history.added","Credits added"),detail:tr("history.addedDetail","Payment verified and credits allocated."),refresh:false,receipt:true},
  expired:{label:tr("history.expired","Checkout expired"),detail:tr("history.expiredDetail","This checkout expired without payment."),refresh:false,receipt:false},
  review:{label:tr("history.review","Payment under review"),detail:tr("history.reviewDetail","Do not pay again. Check your purchase status or contact support if needed."),refresh:true,receipt:false}
});
const validId=id=>typeof id==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
export function purchaseView(p,mode="live"){
  if(!["test","live"].includes(mode))throw Error("Invalid payment mode");
  if(!p||!validId(p.id)||!Object.hasOwn(purchaseStates,p.state)||!Number.isSafeInteger(p.amount)||p.amount<1||
    !Number.isSafeInteger(p.credits)||p.credits<1||typeof p.currency!=="string"||! /^[a-z]{3}$/.test(p.currency))throw Error("Invalid purchase");
  const date=new Date(p.createdAt);
  if(!Number.isFinite(date.getTime()))throw Error("Invalid purchase date");
  // For now show the canonical minor-unit amount for currency exceptions
  // rather than misrepresent a Stripe amount via ISO fraction digits.
  const currency=p.currency.toUpperCase();
  const amount=["EUR","USD","GBP","CAD","AUD"].includes(currency)?
    new Intl.NumberFormat(intlLocale(),{style:"currency",currency}).format(p.amount/100):
    p.amount+" minor units ("+currency+")";
  return {...purchaseStates[p.state],id:p.id,credits:p.credits,amount,date:date.toLocaleString(intlLocale())};
}
if(typeof document!=="undefined"){
  const $=id=>document.getElementById(id);
  const list=$("purchase-list"),status=$("history-status"),refresh=$("refresh-history"),nav=$("purchase-pagination");
  let busy=false,mode=null,retryPage=0,refreshQueued=false;
  const pages=pagination(document,nav,load);
  async function api(path,body){
    const res=await fetch("/api/billing/"+path,{credentials:"same-origin",cache:"no-store",...(body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{})});
    if(!res.ok)throw Error(tr("history.unavailable","Purchase information unavailable"));
    return res.json();
  }
  function el(tag,text,className){
    const node=document.createElement(tag);node.textContent=text;if(className)node.className=className;return node;
  }
  function card(p){
    const v=purchaseView(p,mode),article=el("article","","panel");
    article.append(el("h2",tr("history.heading","{count} credits — {amount}",{count:v.credits,amount:v.amount})),el("p",v.label,"msg"),el("p",v.detail),el("p",v.date,"small"),el("p",tr("history.reference","Reference: {id}",{id:v.id}),"small"));
    const row=el("div","","row");
    if(v.receipt){
      const a=el("a",tr("history.receipt","View Stripe receipt"),"btn ghost");a.href="/api/billing/purchases/"+encodeURIComponent(v.id)+"/receipt";a.target="_blank";a.rel="noopener noreferrer";row.append(a);
    }
    article.append(row);return article;
  }
  async function load(index=0){
    if(busy){if(index===0)refreshQueued=true;return;}
    const cursor=pages.cursor(index);retryPage=index;
    busy=true;refresh.disabled=true;pages.busy(true);list.setAttribute("aria-busy","true");status.textContent=tr("history.loading","Loading purchases…");
    try{
      const data=await api("purchases"+historyQuery(cursor));
      if(!["test","live"].includes(data.mode)||!Array.isArray(data.items)||data.items.length>10||
        (index>0&&mode!==data.mode)||
        !(data.nextCursor===null||validId(data.nextCursor)&&data.items.length===10&&data.nextCursor===data.items.at(-1)?.id&&data.nextCursor!==cursor))throw Error("Invalid history page");
      // Validate the full page before changing the displayed history.
      const ids=new Set();
      for(const p of data.items){
        if(!["paid","fulfilled","review"].includes(p.state))throw Error("Unpaid purchase in history");
        purchaseView(p,data.mode);
        if(ids.has(p.id))throw Error("Repeated purchase");
        ids.add(p.id);
      }
      const previousMode=mode;mode=data.mode;
      let cards;
      try{cards=data.items.map(card);}catch(err){mode=previousMode;throw err;}
      list.replaceChildren(...cards);
      pages.accept(index,data.nextCursor);refresh.hidden=true;
      $("history-caption").textContent=tr("history.caption","Purchases are shown newest first. Only verified payments are shown.");
      status.textContent=ids.size?"":tr("history.none","No purchases yet.");
    }catch{refresh.hidden=false;status.textContent=tr("history.failed","Unable to load purchase history. Please try again.");}
    finally{busy=false;refresh.disabled=false;pages.busy(false);list.setAttribute("aria-busy","false");if(refreshQueued){refreshQueued=false;void load(0);}}
  }
  refresh.onclick=()=>load(retryPage);window.addEventListener("wefix:balance-updated",()=>load(0));window.addEventListener("wefix:credits-changed",()=>load(0));load();
}
