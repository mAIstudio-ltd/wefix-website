import {loadStripeJs,appearance} from "./stripe-checkout.js";
import {tr,intlLocale} from "./i18n-strings.js";
const idValid=(id,prefix)=>typeof id==="string"&&id.length<=255&&new RegExp("^"+prefix+"_[A-Za-z0-9]+$").exec(id)?.[0]===id;
export function validateSetup(data){
  if(!idValid(data?.setupIntentId,"seti")||!/^pk_test_[A-Za-z0-9]+$/.test(data.publishableKey)||
    typeof data.clientSecret!=="string"||data.clientSecret.length>2048||!data.clientSecret.startsWith(data.setupIntentId+"_secret_")||
    ! /^[!-~]+$/.test(data.clientSecret.slice(data.setupIntentId.length+8)))throw Error("Invalid card setup");
  return data;
}
export function validateCards(data){
  if(!Array.isArray(data?.cards)||data.cards.length>100)throw Error("Invalid card list");
  const ids=new Set();
  for(const card of data.cards){
    if(!idValid(card?.id,"pm")||ids.has(card.id)||! /^[a-z_]{1,24}$/.test(card.brand)||! /^\d{4}$/.test(card.last4)||
      !Number.isInteger(card.expMonth)||card.expMonth<1||card.expMonth>12||!Number.isInteger(card.expYear)||
      card.expYear<2000||card.expYear>9999||typeof card.isDefault!=="boolean")throw Error("Invalid card list");
    ids.add(card.id);
  }
  return data.cards;
}
export async function confirmCardSetup(stripe,elements,id,origin){
  const submitted=await elements.submit();
  if(submitted?.error)throw Error(tr("cards.checkDetails","Check your card details"));
  const result=await stripe.confirmSetup({elements,redirect:"if_required",confirmParams:{return_url:origin+"/billing/cards/return"}});
  if(result?.error||result?.setupIntent?.id!==id||result.setupIntent.status!=="succeeded")throw Error(tr("cards.notVerified","Card could not be verified"));
  return id;
}
export function mountCardManager(doc,win){
  const $=id=>doc.getElementById(id),add=$("manage-cards"),list=$("saved-cards"),status=$("cards-status"),
    listStatus=$("saved-cards-status"),setupForm=$("card-setup-form"),editForm=$("card-edit-form"),save=$("save-card");
  let busy=false,setup=null,stripe=null,elements=null,element=null,editing=null,loaded=[],confirmedSetup=null;
  const onCards=()=>win.location.hash==="#/account/cards";
  async function api(path,body){
    const res=await win.fetch("/api/billing/payment-methods"+path,{credentials:"same-origin",cache:"no-store",
      ...(body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{})});
    if(!res.ok)throw Error(tr("cards.unavailable","Card request unavailable"));
    return res.json();
  }
  function button(label,fn){
    const b=doc.createElement("button");b.type="button";b.className="btn ghost";b.textContent=label;b.onclick=fn;return b;
  }
  function masked(card){return card.brand.replaceAll("_"," ").toUpperCase()+" •••• "+card.last4;}
  function brand(node,card){
    node.dataset.brand=card.brand;
    node.textContent=({visa:"VISA",mastercard:"Mastercard",amex:"AMEX",discover:"Discover",jcb:"JCB",diners:"Diners Club",unionpay:"UnionPay"})[card.brand]||tr("cards.card","Card");
  }
  function render(data){
    loaded=validateCards(data);
    list.replaceChildren(...loaded.map(card=>{
      const li=doc.createElement("li"),info=doc.createElement("div"),name=doc.createElement("strong"),expiry=doc.createElement("p"),actions=doc.createElement("div");
      name.textContent=masked(card)+(card.isDefault?" — Default":"");expiry.className="small";
      expiry.textContent=tr("cards.expires","Expires {date}",{date:String(card.expMonth).padStart(2,"0")+"/"+card.expYear});
      const mark=doc.createElement("span");mark.className="wefix-card-brand";brand(mark,card);mark.setAttribute("aria-hidden","true");info.className="wefix-card-identity";const details=doc.createElement("div");details.append(name,expiry);info.append(mark,details);actions.className="wefix-card-actions";
      if(!card.isDefault&&Date.UTC(card.expYear,card.expMonth,1)>Date.now())actions.append(button(tr("cards.makeDefault","Make default"),()=>change({id:card.id,operation:"default"})));
      actions.append(button(tr("cards.edit","Edit"),()=>edit(card)),button(tr("cards.remove","Remove"),()=>{
        if(!busy&&win.confirm(tr("cards.confirmRemove","Remove {card} from WeFix?",{card:masked(card)})))change({id:card.id,operation:"remove"});
      }));li.append(info,actions);return li;
    }));
    listStatus.textContent=loaded.length?"":tr("cards.none","No saved cards yet.");
  }
  function setBusy(value){
    busy=value;add.disabled=value||!setupForm.hidden||!editForm.hidden;
    save.disabled=value||!element;
    for(const b of list.querySelectorAll("button"))b.disabled=value||!setupForm.hidden||!editForm.hidden;
    for(const b of editForm.querySelectorAll("button"))b.disabled=value;
    $("cancel-card").disabled=value;
  }
  function closeSetup(){
    element?.destroy();element=null;elements=null;stripe=null;setup=null;confirmedSetup=null;
    setupForm.hidden=true;save.disabled=true;$("card-payment-element").replaceChildren();
  }
  function closeEdit(){editing=null;editForm.hidden=true;}
  async function read(){
    if(!onCards()||busy)return;
    setBusy(true);listStatus.textContent=tr("cards.loading","Loading payment methods…");
    try{render(await api(""));}
    catch{loaded=[];list.replaceChildren();listStatus.textContent=tr("cards.loadFailed","Unable to load cards. Reopen Payment methods to try again.");}
    finally{setBusy(false);}
  }
  add.onclick=async()=>{
    if(busy||!setupForm.hidden||!editForm.hidden)return;
    setBusy(true);status.textContent=tr("cards.loadingForm","Loading secure card form…");
    try{
      setup=validateSetup(await api("/setup",{attempt:win.crypto.randomUUID()}));
      const factory=await loadStripeJs();stripe=factory(setup.publishableKey);
      elements=stripe.elements({clientSecret:setup.clientSecret,appearance:appearance(name=>win.getComputedStyle(doc.documentElement).getPropertyValue(name))});
      element=elements.create("payment",{layout:"tabs",wallets:{applePay:"never",googlePay:"never",link:"never"}});
      setupForm.hidden=false;element.mount($("card-payment-element"));status.textContent="";
    }catch{closeSetup();status.textContent=tr("cards.formFailed","Unable to load the secure card form.");}
    finally{setBusy(false);}
  };
  $("cancel-card").onclick=()=>{if(!busy){closeSetup();status.textContent="";setBusy(false);}};
  setupForm.onsubmit=async event=>{
    event.preventDefault();if(busy||!setup||!elements)return;
    setBusy(true);status.textContent=tr("cards.saving","Saving card…");
    try{
      if(!confirmedSetup)confirmedSetup=await confirmCardSetup(stripe,elements,setup.setupIntentId,win.location.origin);
      render(await api("/confirm",{setupIntentId:confirmedSetup}));closeSetup();status.textContent=tr("cards.saved","Card saved.");
    }catch{status.textContent=confirmedSetup?tr("cards.acceptedAgain","Card details accepted. Select Save card again to finish verification."):tr("cards.verifyDetails","Card could not be verified. Check your details before trying again.");}
    finally{setBusy(false);}
  };
  function edit(card){
    if(busy||!setupForm.hidden||!editForm.hidden)return;
    editing=card.id;$("card-edit-label").textContent=masked(card);brand($("card-edit-brand"),card);
    const month=$("card-exp-month"),year=$("card-exp-year");
    const option=(value,label)=>{const o=doc.createElement("option");o.value=value;o.textContent=label;return o;};
    month.replaceChildren(...Array.from({length:12},(_,i)=>option(i+1,new Intl.DateTimeFormat(intlLocale(),{month:"long",timeZone:"UTC"}).format(new Date(Date.UTC(2020,i,1)))+" ("+String(i+1).padStart(2,"0")+")")));
    const current=new Date().getFullYear(),years=[...new Set([card.expYear,...Array.from({length:21},(_,i)=>current+i)])].sort((a,b)=>a-b);
    year.replaceChildren(...years.map(y=>option(y,String(y))));month.value=card.expMonth;year.value=card.expYear;
    editForm.hidden=false;status.textContent="";setBusy(false);
  }
  $("cancel-card-edit").onclick=()=>{if(!busy){closeEdit();setBusy(false);}};
  editForm.onsubmit=event=>{
    event.preventDefault();if(busy||!editing)return;
    change({id:editing,operation:"edit",expMonth:Number($("card-exp-month").value),expYear:Number($("card-exp-year").value)});
  };
  async function change(body){
    if(busy)return;setBusy(true);status.textContent=tr("cards.updating","Updating card…");
    try{render(await api("/change",body));closeEdit();status.textContent=body.operation==="remove"?tr("cards.removed","Card removed."):tr("cards.updated","Card updated.");}
    catch{
      // The provider may have accepted the mutation even if the response
      // was lost. Re-read before exposing further row actions.
      closeEdit();list.replaceChildren();loaded=[];
      try{render(await api(""));}catch{listStatus.textContent=tr("cards.listFailed","Unable to load payment methods.");}
      status.textContent=tr("cards.changeUnconfirmed","Unable to confirm the change. Check your card list.");
    }finally{setBusy(false);}
  }
  async function init(){
    const url=new URL(win.location.href),id=url.searchParams.get("card_setup"),returnError=url.searchParams.has("card_setup_error");
    if(id||returnError){
      url.searchParams.delete("card_setup");url.searchParams.delete("card_setup_error");
      win.history.replaceState(null,"",url.pathname+url.search+"#/account/cards");
      setBusy(true);
      try{
        if(!idValid(id,"seti")||returnError)throw Error();
        render(await api("/confirm",{setupIntentId:id}));status.textContent=tr("cards.saved","Card saved.");
      }catch{status.textContent=tr("cards.verifyFailed","Unable to verify the card. Check your saved cards.");}
      finally{setBusy(false);}
    }
    await read();
  }
  win.addEventListener("hashchange",()=>{if(onCards())read();else if(!busy){closeSetup();closeEdit();setBusy(false);}});
  win.addEventListener("pageshow",e=>{if(e.persisted)read();});
  void init();
}
