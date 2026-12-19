import {loadStripeJs,initialise,appearance,confirmPayment} from "./stripe-checkout.js";
import {statusPoller} from "./billing-status-poller.js";
import {tr,intlLocale} from "./i18n-strings.js";
const $=id=>document.getElementById(id);
const say=message=>{if($("billing-status").textContent!==message)$("billing-status").textContent=message;};
let key,mode;
let attempt,quote,actions,element,busy=false,confirmed=false;
let catalogue=[],lastState=null,ready=false,returnUnverified=false;
const validId=v=>typeof v==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const validPackage=v=>typeof v==="string"&&v.length<=40&&/^[a-z][a-z0-9_-]*$/.exec(v)?.[0]===v;
const validPurchase=p=>!!p&&validId(p.id)&&p.id.length===36&&validPackage(p.packageId)&&["pending","paid","fulfilled","review","expired"].includes(p.state);
function remember(value){
  // Storage is only a convenience: the authenticated server reservation
  // is authoritative. Privacy-restricted browsers may deny every access.
  attempt=value;
  try{sessionStorage.setItem(key,JSON.stringify(value));}catch{}
}
function forget(){try{sessionStorage.removeItem(key);}catch{}}
function storedAttempt(){
  try{
    const v=JSON.parse(sessionStorage.getItem(key)||"null");
    if(v&&validId(v.purchaseId)&&v.purchaseId.length===36&&validPackage(v.packageId))return v;
  }catch{}
  return null;
}
async function outstandingPurchase(){
  const data=await api("outstanding");
  if(data?.purchase===null)return null;
  if(!validPurchase(data?.purchase)||!["pending","paid"].includes(data.purchase.state))throw Error("Invalid outstanding purchase");
  return data.purchase;
}
async function api(path,body,signal){
  const res=await fetch("/api/billing/"+path,{credentials:"same-origin",cache:"no-store",signal:signal??AbortSignal.timeout(90000),...(body?{method:"POST",headers:{"Content-Type":"application/json","X-WeFix-Locale":typeof wefixI18n!=="undefined"?wefixI18n.locale:"en"},body:JSON.stringify(body)}:{})});
  if(!res.ok)throw Object.assign(Error(tr("billing.requestUnavailable","Payment request unavailable. Please try again or check your account.")),{status:res.status});
  return res.json();
}
const poller=statusPoller({
  read:(id,signal)=>api("purchases/"+encodeURIComponent(id),undefined,AbortSignal.any([signal,AbortSignal.timeout(10000)])),
  onStatus:(p,id)=>{
    if(!attempt||attempt.purchaseId!==id||p?.id!==id||!["pending","paid","fulfilled","review","expired"].includes(p.state))throw Error("Unexpected purchase status");
    // A GET snapshot has no provider-derived resumable/cancellable evidence.
    // Never use it to reopen checkout or regress an already verified payment.
    if(p.state==="pending"){
      if(lastState==="paid")throw Error("Unexpected payment state");
      return true;
    }
    if(lastState==="paid"&&p.state==="expired")throw Error("Unexpected payment state");
    renderStatus(p,true);
    return p.state==="paid";
  },
  onError:err=>{
    if([401,403,404].includes(err?.status)){
      say(lastState==="paid"?tr("billing.verifiedSignIn","Payment verified. Sign in again to check credit allocation."):tr("billing.signInExisting","Sign in again to check the existing purchase."));
      return false;
    }
    return true;
  },
  onExhausted:()=>{
    $("check-status").hidden=lastState==="paid";
    say(lastState==="paid"?tr("billing.verifiedPending","Payment verified. Credits are still being added automatically. You can leave this page and check your purchase history later."):tr("billing.notVerified","Payment is not yet verified. You can check the existing purchase again or return to your purchase history."));
  }
});
function visibility(){
  if(document.visibilityState==="hidden")poller.pause();
  else poller.resume();
}
document.addEventListener?.("visibilitychange",visibility);
globalThis.addEventListener?.("pagehide",()=>poller.stop());
visibility();
function closeElement(){
  $("payment-loading").hidden=true;
  element?.destroy();element=null;actions=null;quote=null;
  $("payment").hidden=true;$("pay").disabled=true;
}
function clearAttempt(){
  poller.stop();lastState=null;forget();attempt=null;confirmed=false;returnUnverified=false;closeElement();
}
// Analytics hooks (js/checkout-analytics.js). Package, price and the site's own
// purchase ID only; never payment details or Stripe references.
function notify(name,packageId,purchaseId){
  const pkg=catalogue.find(p=>p.id===packageId);
  if(!pkg)return;
  try{document.dispatchEvent(new CustomEvent(name,{detail:{mode,packageId:pkg.id,amount:pkg.amount,currency:pkg.currency,credits:pkg.credits,purchaseId}}));}catch{}
}
function showPackages(message){
  clearAttempt();ready=true;$("packages").hidden=false;$("retry").hidden=true;$("buy-more").hidden=true;
  $("cancel-checkout").hidden=true;$("check-status").hidden=true;say(message);
}
function renderStatus(p,fromPoll=false){
  if(!attempt||!validPurchase(p)||p.id!==attempt.purchaseId||p.packageId!==attempt.packageId)throw Error("Unexpected purchase status");
  ready=true;returnUnverified=false;lastState=p.state;
  closeElement();$("packages").hidden=true;$("retry").hidden=true;$("cancel-checkout").hidden=true;$("buy-more").hidden=true;
  $("check-status").hidden=true;
  if(p.state==="fulfilled"||p.state==="paid")notify("wefix:purchase-verified",p.packageId,p.id);
  if(p.state==="fulfilled"){showPackages(tr("billing.creditsAdded","Payment verified. Your credits have been added."));globalThis.dispatchEvent?.(new Event("wefix:credits-changed"));}
  else if(p.state==="paid"){confirmed=true;say(tr("billing.creditsAdding","Payment verified. Your credits are being added."));if(!fromPoll)poller.start(p.id);}
  else if(p.state==="review"){poller.stop();confirmed=true;say(tr("billing.review","Your payment requires review. Do not pay again."));}
  else if(p.state==="expired")showPackages(tr("billing.closedNoPayment","This checkout closed without payment. You can choose another package."));
  else {
    poller.stop();$("cancel-checkout").hidden=p.cancellable!==true;
    if(p.resumable&&catalogue.some(pkg=>pkg.id===attempt.packageId)){
      confirmed=false;remember({...attempt,confirming:false});$("retry").hidden=false;
      say(tr("billing.continueOrChoose","Continue your existing payment or choose a different package."));
    }else if(p.cancellable)say(tr("billing.closed","This checkout is closed to further payment. Choose a different package."));
    else {confirmed=true;say(tr("billing.checking","Checking your payment…"));if(!fromPoll)poller.start(p.id);}
  }
}
async function check(){
  if(!attempt||busy)return;
  poller.stop();busy=true;confirmed=true;$("retry").hidden=true;$("check-status").disabled=true;$("cancel-checkout").disabled=true;
  try{
    const p=await api("purchases/"+attempt.purchaseId+"/recover",{});
    if(lastState==="paid"&&["pending","expired"].includes(p.state))throw Error("Unexpected payment state");
    renderStatus(p);
  }catch(err){
    // Local attempt may predate any durable reservation. Discover the
    // authoritative outstanding row before allowing a fresh checkout.
    let recovered=false;
    if(err?.status===404&&lastState!=="paid"){
      try{
        const outstanding=await outstandingPurchase();
        if(!outstanding&&!returnUnverified){showPackages(tr("billing.noActive","No active purchase found. Choose a package to continue."));recovered=true;}
        else if(outstanding){
          remember({purchaseId:outstanding.id,packageId:outstanding.packageId,confirming:true});confirmed=true;
          renderStatus(await api("purchases/"+attempt.purchaseId+"/recover",{}));recovered=true;
        }
      }catch{}
    }
    if(!recovered){say(lastState==="paid"?tr("billing.refreshFailed","Payment verified. Unable to refresh credit allocation. Please check again; do not pay again."):tr("billing.verifyFailed","Unable to verify payment yet. Please check again. Do not pay again."));$("check-status").hidden=false;$("cancel-checkout").hidden=true;}
  }finally{busy=false;$("payment-loading").hidden=true;$("check-status").disabled=false;$("cancel-checkout").disabled=false;}
}
async function cancelCheckout(){
  if(!attempt||busy)return;
  poller.stop();busy=true;confirmed=true;$("cancel-checkout").disabled=true;$("check-status").disabled=true;
  closeElement();$("retry").hidden=true;$("cancel-checkout").hidden=true;
  try{
    remember({...attempt,confirming:true});
    const p=await api("purchases/"+attempt.purchaseId+"/cancel",{});
    if(p?.state==="expired")notify("wefix:checkout-cancelled",attempt.packageId,attempt.purchaseId);
    renderStatus(p);
  }catch{
    say(tr("billing.cancelUnconfirmed","Unable to confirm that this checkout was cancelled. Check payment status before paying again."));
    $("check-status").hidden=false;
  }finally{busy=false;$("cancel-checkout").disabled=false;$("check-status").disabled=false;}
}
async function start(pkg){
  if(!ready||busy||confirmed||!validPackage(pkg?.id)||attempt&&attempt.packageId!==pkg.id)return;
  poller.stop();lastState=null;busy=true;$("retry").hidden=true;$("packages").hidden=true;$("cancel-checkout").hidden=true;$("buy-more").hidden=true;$("pay").disabled=true;
  $("payment-loading-label").textContent=tr("billing.loadingForm","Loading secure payment form…");$("payment-loading").hidden=false;say("");
  let verify=false;
  try{
    if(!attempt)remember({packageId:pkg.id,purchaseId:crypto.randomUUID()});
    quote=await api("checkout",{packageId:attempt.packageId,purchaseId:attempt.purchaseId});
    if(quote.id!==attempt.purchaseId||quote.amount!==pkg.amount||quote.currency!==pkg.currency||quote.credits!==pkg.credits||!new RegExp("^cs_"+mode+"_[A-Za-z0-9]+$").test(quote.sessionId))throw Error("Quote mismatch");
    remember({...attempt,sessionId:quote.sessionId});
    notify("wefix:checkout-started",attempt.packageId,attempt.purchaseId);
    const sdk=await loadStripeJs(),style=getComputedStyle(document.documentElement);
    element?.destroy();
    const initialized=await initialise(sdk,quote,appearance(name=>style.getPropertyValue(name)));
    actions=initialized.actions;element=initialized.element;
    $("payment").hidden=false;$("quote").textContent=quote.credits+" credits — "+initialized.total;
    element.mount($("payment-element"));$("pay").textContent=tr("billing.pay","Pay {amount}",{amount:initialized.total});$("pay").disabled=false;
    $("payment-loading").hidden=true;$("cancel-checkout").hidden=false;say("");
  }catch(err){
    closeElement();
    if(err?.status===409){
      // Another tab may have reserved the purchase first. Recover that
      // authoritative ID instead of repeatedly attempting a different one.
      try{
        const outstanding=await outstandingPurchase();
        if(outstanding){
          remember({purchaseId:outstanding.id,packageId:outstanding.packageId,confirming:true});
          confirmed=true;verify=true;
        }
      }catch{}
    }
    if(!verify){
      say(err?.status===429?tr("billing.tooMany","Too many checkout attempts. Please wait a minute and check status."):tr("billing.openFailed","Checkout could not be opened. Check payment status before retrying."));
      $("check-status").hidden=false;
      // Do not reopen an ambiguous Session without a status check.
      confirmed=true;if(attempt)remember({...attempt,confirming:true});
    }
  }finally{busy=false;}
  if(verify||confirmed)await check();
}
$("retry").onclick=()=>{const pkg=catalogue.find(p=>p.id===attempt?.packageId);if(pkg)start(pkg);else say(tr("billing.packageGone","This package is no longer available. Cancel the checkout if available."));};
$("check-status").onclick=check;
$("cancel-checkout").onclick=cancelCheckout;
$("buy-more").onclick=()=>{if(ready&&!busy&&!$("buy-more").hidden)showPackages(tr("billing.chooseAnother","Choose another credit package."));};
$("pay").onclick=async()=>{
  if(busy||confirmed||!actions)return;
  busy=true;$("pay").disabled=true;$("cancel-checkout").hidden=true;
  try{
    // Persist before confirmation so reload never blindly starts a new payment.
    remember({...attempt,confirming:true});
    await confirmPayment(actions,quote);
    confirmed=true;closeElement();say(tr("billing.checking","Checking your payment…"));
  }catch{
    // Ambiguous network errors must not cause a second payment attempt.
    confirmed=true;closeElement();
    say(tr("billing.confirmFailed","Payment confirmation did not complete. Check payment status before retrying."));
  }finally{busy=false;}
  await check();
};
(async()=>{
  $("packages").hidden=true;say(tr("billing.checkingExisting","Checking for an existing purchase…"));
  try{
    const params=new URL(location.href).searchParams;
    const returned=params.getAll("session_id");
    // Remove the provider reference from the visible URL as soon as possible.
    // Keep it only in memory for the owner-scoped return request.
    if(returned.length){returnUnverified=true;try{history.replaceState(null,"",location.pathname);}catch{}}
    const data=await api("packages");
    if(!["test","live"].includes(data?.mode)||typeof data.account!=="string"||!/^acct_[A-Za-z0-9]+$/.test(data.account)||
      !Array.isArray(data.packages)||data.packages.length<1||data.packages.length>20||
      typeof data.ownerScope!=="string"||!/^[a-f0-9]{64}$/.test(data.ownerScope))throw Error("Invalid catalogue");
    const ids=new Set();
    for(const pkg of data.packages){
      if(!validPackage(pkg?.id)||ids.has(pkg.id)||!Number.isSafeInteger(pkg.amount)||pkg.amount<1||
        !Number.isSafeInteger(pkg.credits)||pkg.credits<1||!["eur","usd","gbp","cad","aud"].includes(pkg.currency))throw Error("Invalid package");
      ids.add(pkg.id);
    }
    mode=data.mode;key="wefix-checkout-v3-"+data.account+"-"+mode+"-"+data.ownerScope;catalogue=data.packages;
    const ordered=[...catalogue].sort((a,b)=>a.credits-b.credits);
    const sameCurrency=ordered.every(p=>p.currency===ordered[0].currency);
    const cheapest=sameCurrency&&ordered.length>1?ordered.reduce((a,b)=>b.amount*a.credits<a.amount*b.credits?b:a):null;
    const best=cheapest&&ordered.every(p=>p===cheapest||p.amount*cheapest.credits>cheapest.amount*p.credits)?cheapest:null;
    for(const [index,pkg] of ordered.entries()){
      const b=document.createElement("button");b.type="button";b.className="wefix-package"+(pkg===best?" best":"");
      const fmt=new Intl.NumberFormat(intlLocale(),{style:"currency",currency:pkg.currency});
      const add=(cls,label)=>{const span=document.createElement("span");span.className=cls;span.textContent=label;b.append(span);};
      if(pkg===best)add("wefix-package-badge",tr("billing.bestValue","Best value"));
      const names={small:tr("billing.small","Small"),medium:tr("billing.medium","Medium"),large:tr("billing.large","Large")};
      const name=ordered.length===3?[tr("billing.small","Small"),tr("billing.medium","Medium"),tr("billing.large","Large")][index]:Object.hasOwn(names,pkg.id)?names[pkg.id]:null;
      if(name)add("wefix-package-name",name);
      add("wefix-package-credits",tr("billing.credits","{count} credits",{count:new Intl.NumberFormat(intlLocale()).format(pkg.credits)}));
      add("wefix-package-price",fmt.format(pkg.amount/100));
      add("wefix-package-unit",fmt.format(pkg.amount/100/pkg.credits)+" per credit");
      add("wefix-package-cta",tr("billing.buyFor","Buy for {amount}",{amount:fmt.format(pkg.amount/100)}));
      b.onclick=()=>start(pkg);$("package-list").append(b);
    }
    attempt=storedAttempt();
    if(returned.length){
      if(returned.length!==1||returned[0].length>255||new RegExp("^cs_"+mode+"_[A-Za-z0-9]+$").exec(returned[0])?.[0]!==returned[0])throw Error("Invalid payment return");
      try{
        const p=await api("return",{sessionId:returned[0]});
        if(!validPurchase(p))throw Error("Invalid payment return");
        remember({purchaseId:p.id,packageId:p.packageId,confirming:true});confirmed=true;
        if(p.state==="pending")await check();else renderStatus(p);
        return;
      }catch{
        // A temporary return failure must not expose new packages. Recover
        // only an already-owned attempt through the authenticated API.
      }
    }
    const outstanding=await outstandingPurchase();
    if(outstanding){remember({purchaseId:outstanding.id,packageId:outstanding.packageId,confirming:true});confirmed=true;await check();return;}
    if(attempt){confirmed=true;await check();return;}
    if(returnUnverified){$("payment-loading").hidden=true;say(tr("billing.returnFailed","Unable to verify the returned payment. Check your purchase history before paying again."));return;}
    showPackages("");
  }catch{
    ready=false;$("packages").hidden=true;$("payment-loading").hidden=true;
    say(returnUnverified?tr("billing.returnFailed","Unable to verify the returned payment. Check your purchase history before paying again."):tr("billing.unavailable","Checkout unavailable. Return to your account and try again."));
  }
})();
