import {tr as words,intlLocale} from "./i18n-strings.js";
const $=id=>document.getElementById(id);
let loading=false,refreshQueued=false,lastBalance=null,failures=0,timer;
const visible=()=>document.visibilityState==="visible";
let channel;
try{channel=new BroadcastChannel("wefix-credit-refresh");channel.onmessage=()=>{if(visible())void balance();};}catch{}
function schedule(){
  clearTimeout(timer);
  if(visible())timer=setTimeout(balance,failures?Math.min(60000,5000*2**Math.min(failures,4)):5000);
}
async function balance(){
  if(loading){refreshQueued=true;return;}loading=true;clearTimeout(timer);
  const total=$("account-credits"),note=$("account-credit-note"),navs=document.querySelectorAll("[data-nav-credit]");
  try{
    const response=await fetch("/api/billing/balance",{credentials:"same-origin",cache:"no-store",signal:AbortSignal.timeout(10000)});
    if(!response.ok)throw Error();
    const data=await response.json();
    if(data.mode!=="test"||!Number.isSafeInteger(data.credits)||data.credits<0)throw Error();
    const label=words("account.creditCount","{count} credits",{count:new Intl.NumberFormat(intlLocale()).format(data.credits)});
    if(total&&total.textContent!==label)total.textContent=label;
    if(note)note.textContent="";
    for(const nav of navs){nav.textContent=label;nav.hidden=false;}
    if(lastBalance!==null&&lastBalance!==data.credits)window.dispatchEvent(new Event("wefix:balance-updated"));
    lastBalance=data.credits;failures=0;
  }catch{
    failures++;lastBalance=null;
    if(total)total.textContent=words("account.balanceUnavailable","Credit balance unavailable");
    if(note)note.textContent=words("account.historyAvailable","Your purchase history is available.");
    for(const nav of navs)nav.textContent=words("account.credits","Credits");
  }finally{loading=false;if(refreshQueued&&visible()){refreshQueued=false;void balance();}else{refreshQueued=false;schedule();}}
}
window.addEventListener("hashchange",()=>{if(visible())void balance();});
window.addEventListener("wefix:credits-changed",()=>{channel?.postMessage("refresh");void balance();});
document.addEventListener("visibilitychange",()=>{if(visible())void balance();else clearTimeout(timer);});
window.addEventListener("pageshow",e=>{if(e.persisted)void balance();});
window.addEventListener("pagehide",()=>clearTimeout(timer));
void balance();
if($("manage-cards"))import("./card-manager.js").then(({mountCardManager})=>mountCardManager(document,window)).catch(()=>{$("cards-status").textContent=words("account.cardsFailed","Unable to load payment methods.");});

if($("credit-history-table"))import("./credit-history.js").then(({mountCreditHistory})=>mountCreditHistory(document,window)).catch(()=>{$("credit-history-status").textContent=words("account.historyFailed","Unable to load credit history.");});
