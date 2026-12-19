// Cursor navigation keeps server-side ownership validation and avoids loading the entire ledger.
import {tr,intlLocale} from "./i18n-strings.js";
export function pagination(doc,nav,load){
  let cursors=[null],page=0,next=null,busy=false;
  function render(){
    nav.textContent="";
    nav.hidden=page===0&&!next&&cursors.length===1;
    const button=(label,index,current=false)=>{
      const b=doc.createElement("button");b.type="button";b.className="btn ghost";b.textContent=label;b.disabled=busy||index<0||index>=cursors.length;
      if(current){b.setAttribute("aria-current","page");b.disabled=true;}
      b.onclick=()=>load(index);nav.append(b);
    };
    button(tr("pagination.previous","Previous"),page-1);
    for(let i=Math.max(0,page-3);i<Math.min(cursors.length,page+5);i++)button(String(i+1),i,i===page);
    button(tr("pagination.next","Next"),page+1);
  }
  return {cursor:index=>cursors[index],current:()=>page,busy(value){busy=value;render();},accept(index,cursor){
    page=index;next=cursor;
    if(cursor){if(cursors[index+1]!==cursor)cursors.splice(index+1,cursors.length,cursor);}
    else cursors.splice(index+1);
    render();
  }};
}
export const historyQuery=cursor=>"?pageSize=10"+(cursor?"&cursor="+encodeURIComponent(cursor):"");
