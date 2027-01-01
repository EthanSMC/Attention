// Reference coding-agent trajectory. It is evaluated independently from the
// provider track, whose hypotheses and source code must come from the model.
import {scoped} from "./ownership.mjs";
const start = String.raw`function read(p){
 const {gate,blocks,renderable}=p;
 const empty=action=>({action,take:[]});
 if(gate!=="open")return empty(({unavailable:"refresh_link",denied:"stop",gone:"stop",transient:"retry",unverified:"stop"})[gate]||gate);
 if(renderable&&blocks.every(b=>/skeleton|加载中/.test(b.text+b.path.join(" "))))return empty("render");
 let owners=new Set(), sections=new Map();
 for(let i=0;i<blocks.length;i++){
   const b=blocks[i], path=b.path.join(" ");
   if(/comment|related|aside|footer|header|author|recommend|nav|(?:^| )h[1-6]\b/.test(path))continue;
   const a=b.path.findIndex(v=>/^article\b/.test(v));
   if(a<0&&!/js_content|rich_media_content|detail-desc|note-content|post-caption|@articleBody|@description/.test(path))continue;
   const parent=a<0?b.group:b.ancestry[a];
   owners.add(parent);
   if(!sections.has(b.group))sections.set(b.group,[]);
   sections.get(b.group).push(i);
 }
 if(owners.size!==1)return empty("insufficient");
`;
const end = ' return take.length?{action:"read",take:take.sort((a,b)=>a-b)}:empty("insufficient");\n}';
const distinct = String.raw` const seen=new Set(), take=[];
 for(const ids of sections.values()){
   const signal=ids.map(i=>blocks[i].text).join(" ");
   if(ids.length>1&&seen.has(signal))continue;
   seen.add(signal); take.push(...ids);
 }
`;
export const iterations=[
  {name:"Owner hierarchy",difference:"Separate neighbouring articles by ancestor identity, while joining columns of a single article.",
   probe:"One article with several sections versus a feed with sibling articles.",
   reject:"The reader joins multiple owners or removes a column.",
   code:start+' const take=[...sections.values()].flat();\n'+end},
  {name:"Repeated containers",difference:"Drop repeated complete multi-block groups rather than individual sentences.",
   probe:"A duplicate layout versus a repeated sentence inside a legitimate paragraph group.",
   reject:"An unrelated paragraph is dropped, or the duplicate is still returned.",
   code:start+distinct+end},
  {name:"Only request an offered view",difference:"Simplify the second-view check by removing dependence on loading copy.",
   probe:"A permitted blank first view in an unfamiliar locale.",
   reject:"The reader requests an unavailable rendering or scores below the previous version.",
   code:start.replace('renderable&&blocks.every(b=>/skeleton|加载中/.test(b.text+b.path.join(" ")))','renderable')+distinct+end},
  scoped,
];
