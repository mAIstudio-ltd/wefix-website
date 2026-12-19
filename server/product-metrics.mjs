// First-party product counters for Grafana. They cover every visitor, with or
// without analytics consent, because they are plain totals kept in memory:
// no cookies, identifiers, emails, amounts per person or free text, and every
// label comes from a fixed list. Use increase() in Grafana; totals restart
// with the process.
import {consentChoice} from "./analytics.mjs";
const pages=["landing","help","sign_in","app","checkout","purchase_history"];
const locales=["en","es"];
const consents=["accepted","rejected","none"];
const events=["sign_up","session_started","sign_in_failed","waitlist_joined","account_deletion_requested"];
const providers=["google","apple","microsoft","email","other"];
export class ProductMetrics {
  constructor(){
    this.views=new Map(pages.flatMap(p=>locales.flatMap(l=>consents.map(c=>[p+":"+l+":"+c,0]))));
    this.events=new Map(events.map(e=>[e,0]));
    this.linked=new Map(providers.map(p=>[p,0]));
  }
  // Which page group a GET request belongs to, or "" when it is not counted.
  static page(path){
    if(path==="/"||path==="/index.html")return "landing";
    if(path==="/help"||/^\/help\/(?:categories|articles|guides)\//.test(path))return "help";
    if(path==="/sign-in")return "sign_in";
    if(path==="/app")return "app";
    if(path==="/billing/checkout")return "checkout";
    if(path==="/billing/history")return "purchase_history";
    return "";
  }
  view(path,locale,cookieHeader){
    const page=ProductMetrics.page(path);
    if(!page)return;
    const l=locales.includes(locale)?locale:"en",c=consentChoice(cookieHeader)||"none";
    const key=page+":"+l+":"+c;
    this.views.set(key,this.views.get(key)+1);
  }
  event(name){if(this.events.has(name))this.events.set(name,this.events.get(name)+1);}
  accountLinked(provider){const p=providers.includes(provider)?provider:"other";this.linked.set(p,this.linked.get(p)+1);}
  exposition(){
    const out=["# TYPE wefix_product_page_views_total counter"];
    for(const [k,v] of this.views){const [page,locale,consent]=k.split(":");out.push('wefix_product_page_views_total{page="'+page+'",locale="'+locale+'",analytics_consent="'+consent+'"} '+v);}
    out.push("# TYPE wefix_product_events_total counter");
    for(const [k,v] of this.events)out.push('wefix_product_events_total{event="'+k+'"} '+v);
    out.push("# TYPE wefix_product_sign_in_methods_added_total counter");
    for(const [k,v] of this.linked)out.push('wefix_product_sign_in_methods_added_total{provider="'+k+'"} '+v);
    return out.join("\n")+"\n";
  }
}
export const productMetrics=new ProductMetrics();
