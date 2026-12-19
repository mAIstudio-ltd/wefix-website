import {pagination,historyQuery} from "./history-pagination.js";
import {tr as words,intlLocale} from "./i18n-strings.js";
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export function mountCreditHistory(doc,win,fetchImpl=fetch){
  const $=id=>doc.getElementById(id);
  const table=$("credit-history-table"),rows=$("credit-history-rows"),status=$("credit-history-status"),note=$("credit-history-note"),more=$("credit-history-more");
  if(!table||!rows||!status||!note||!more)return;
  let loading=false,refreshQueued=false,retryPage=0;
  const pages=pagination(doc,$("credit-pagination"),load);
  async function load(index=0){
    if(loading){if(index===0)refreshQueued=true;return;}
    loading=true;more.disabled=true;pages.busy(true);retryPage=index;
    status.textContent=words("credits.loading","Loading credit history…");
    try{
      const response=await fetchImpl("/api/billing/credit-history"+historyQuery(pages.cursor(index)),{credentials:"same-origin",cache:"no-store"});
      if(!response.ok)throw Error();
      const data=await response.json();
      if(!["test","live"].includes(data?.mode)||typeof data.available!=="boolean"||!Array.isArray(data.items)||data.items.length>10||
        (data.nextCursor!==null&&(typeof data.nextCursor!=="string"||!UUID.test(data.nextCursor))))throw Error();
      if(!data.available){
        if(data.items.length||data.nextCursor)throw Error();
        rows.textContent="";table.hidden=true;more.hidden=true;pages.accept(0,null);note.textContent="";
        status.textContent=words("credits.notConnected","Credit history is not connected yet.");return;
      }
      if(data.mode!=="test")throw Error();
      const elements=data.items.map(item=>{
        if(!UUID.test(item?.id)||item.kind!=="purchase"||!Number.isSafeInteger(item.credits)||item.credits<1||typeof item.date!=="string"||!Number.isFinite(Date.parse(item.date)))throw Error();
        const tr=doc.createElement("tr");
        for(const label of [new Intl.DateTimeFormat(intlLocale(),{dateStyle:"medium"}).format(new Date(item.date)),words("credits.purchased","Credits purchased"),"+"+new Intl.NumberFormat(intlLocale()).format(item.credits)]){
          const td=doc.createElement("td");td.textContent=label;tr.append(td);
        }
        return tr;
      });
      if(data.nextCursor!==null&&data.nextCursor!==data.items.at(-1)?.id)throw Error();
      rows.textContent="";
      for(const row of elements)rows.append(row);
      pages.accept(index,data.nextCursor);
      table.hidden=!elements.length;
      more.hidden=true;
      note.textContent=words("credits.testOnly","Test credits only. Photo-job credit changes are not connected in this environment.");
      status.textContent=table.hidden?words("credits.none","No credit changes yet."):"";
    }catch{status.textContent=words("credits.failed","Unable to load credit history. Try again.");more.textContent=words("credits.tryAgain","Try again");more.hidden=false;}
    finally{loading=false;more.disabled=false;pages.busy(false);if(refreshQueued){refreshQueued=false;void load(0);}}
  }
  more.addEventListener("click",()=>load(retryPage));
  win.addEventListener("wefix:credits-changed",()=>load(0));
  win.addEventListener("wefix:balance-updated",()=>load(0));
  win.addEventListener("pageshow",e=>{if(e.persisted)load(0);});
  doc.addEventListener("visibilitychange",()=>{if(doc.visibilityState==="visible")load(0);});
  void load(0);
}
