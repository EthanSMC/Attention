import {parseHTML} from "linkedom";
import {z} from "zod";

export const Site = z.enum(["wx","xhs"]);
export const Gate = z.enum(["open","verify","login","unavailable","gone","denied","transient","unverified"]);
const block = z.object({
  text:z.string().min(1).max(12_000),path:z.array(z.string().max(128)).max(12),
  group:z.number().int().min(0).max(8192),tag:z.string().max(24),
  ancestry:z.array(z.number().int().min(0).max(8192)).max(12),
}).strict();
export const Frame = z.object({
  site:Site, gate:Gate, renderable:z.boolean(), blocks:z.array(block).max(2048),
}).strict().refine(f=>f.gate==="open" || (!f.blocks.length && !f.renderable));

const strip = txt=>txt.replace(/[\u200b\ufeff]/gu,"").replace(/\s+/gu," ").trim();
const safeToken = token=>/^[a-zA-Z_-][a-z0-9_-]{0,31}$/iu.test(token);
const bodyGroups = new Set(["article","main","section","aside","div","address","nav","ol","ul","footer","figure","header"]);

// For pinned public fixtures and synthetic HTML only. No request, URL,
// script state, hidden content, image source, cookie, or DOM capability.
// Blocked frames are constructed from categorical facts without parsing HTML.
export function frame(site,html,gate="open",renderable=false) {
  const empty=reason=>Frame.parse({site,gate:reason,blocks:[],renderable:false});
  if(gate!=="open")return empty(gate);
  if(typeof html!=="string"||Buffer.byteLength(html)>2*1024*1024)return empty("unverified");
  const {document}=parseHTML(/<html\b/iu.test(html)?html:"<html><body>"+html+"</body></html>");
  if(!document.body)return empty("unverified");
  for(const e of document.querySelectorAll("script,noscript,iframe,style,link,object,template,form,button,input,select,textarea,svg,canvas,video,audio,dialog,[hidden],[aria-hidden=true],[inert]"))e.remove();
  for(const e of document.querySelectorAll("[style]")){
    if(/(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|opacity\s*:\s*0(?:\.0*)?)\s*(?:!important)?\s*(?:$|;)/iu.test(e.getAttribute("style")||"")) e.remove();
  }
  const blocks=[];
  let groups=0;
  const todo=[{node:document.body, path:[], ancestry:[], group:0, tag:"body"}];
  while(todo.length) {
    const {node,path,ancestry,group,tag}=todo.pop();
    if(node.nodeType===3){
      const text=strip(node.textContent || "");
      if(!text)continue;
      if(text.length>12_000 || blocks.length>=2048)return empty("unverified");
      blocks.push({text,path,ancestry,group,tag});
    }else if(node.nodeType===1){
      const type=node.tagName.toLowerCase().slice(0,24);
      const section=bodyGroups.has(type)? ++groups : group;
      if(groups>8192)return empty("unverified");
      const classes=[...node.classList].filter(safeToken).slice(0,3);
      const id=safeToken(node.id||"")?"#"+node.id:"";
      const feature=["role","itemprop"].map(k=>node.getAttribute(k)).filter(s=>s&&safeToken(s));
      const key=(type+id+classes.map(c=>"."+c).join("")+feature.map(s=>"@"+s).join("")).slice(0,128);
      const parents=[...path,key].slice(-12);
      const ids=[...ancestry,section].slice(-12);
      for(let c=node.lastChild;c;c=c.previousSibling)todo.push({node:c,path:parents,ancestry:ids,group:section,tag:type});
    }
  }
  const input={site,gate,renderable:Boolean(renderable),blocks};
  return Buffer.byteLength(JSON.stringify(input))>180_000 ? empty("unverified"):Frame.parse(input);
}

export const comparable = text => text.normalize("NFKC").replace(/\s+/gu,"");
export const recovery=Object.freeze({
  verify:"verify", login:"login", unavailable:"refresh_link", gone:"stop",
  denied:"stop", transient:"retry", unverified:"stop",
});
