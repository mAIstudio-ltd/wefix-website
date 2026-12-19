import {rankSearch,searchTerms} from "./help-search.js";
// Page language (js/i18n.js); English when unavailable.
const say=(key,fallback,vars)=>window.wefixI18n?window.wefixI18n.t(key,vars,fallback):fallback.replace("{count}",vars?.count);
const form=document.getElementById("help-search-form");
if(form){
  const input=form.querySelector("input[name=q]"),results=document.getElementById("help-results"),
    browse=document.getElementById("help-browse"),count=document.getElementById("help-result-count"),
    empty=document.getElementById("help-no-results"),clear=document.getElementById("help-clear");
  const entries=[...results.querySelectorAll("[data-help-slug]")].map(card=>({
    slug:card.dataset.helpSlug,title:card.dataset.helpTitle,category:card.dataset.helpCategory,
    description:card.dataset.helpDescription,body:card.dataset.helpBody,position:Number(card.dataset.helpPosition),card
  }));
  function refresh(){
    const active=input.value.trim().length>0;
    const matched=active?rankSearch(entries,input.value):[];
    const set=new Set(matched.map(m=>m.slug));
    results.hidden=!active;browse.hidden=active;clear.hidden=!active;
    for(const entry of entries)entry.card.hidden=!set.has(entry.slug);
    for(const entry of matched)results.append(entry.card);
    count.textContent=active?(matched.length===1?say("help.oneFound","1 article found",{count:1}):say("help.manyFound","{count} articles found",{count:matched.length})):"";
    empty.hidden=!active||matched.length>0;
    if(!empty.hidden)empty.textContent=searchTerms(input.value).length?
      say("help.noMatches","No matching articles. Try different or fewer keywords, browse by topic, or contact support."):
      say("help.enterTopic","Enter a topic such as restore, upload or credits.");
  }
  input.addEventListener("input",refresh);
  form.addEventListener("submit",event=>{event.preventDefault();refresh();});
  clear.addEventListener("click",()=>{input.value="";refresh();input.focus();});
  window.addEventListener("pageshow",refresh);
  refresh();
}
const topic=document.getElementById("topic"),suggestions=document.getElementById("support-guidance-suggestions");
if(topic&&suggestions){
  const groups=[...suggestions.querySelectorAll("[data-support-guidance-topic]")];
  const refresh=()=>{for(const group of groups)group.hidden=group.dataset.supportGuidanceTopic!==topic.value;};
  topic.addEventListener("change",refresh);window.addEventListener("pageshow",refresh);refresh();
}
