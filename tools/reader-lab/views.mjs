import {validateSource,parseReader} from "./contract.mjs";

// Independent, removable input transformations. They can only remove visible
// candidates or ask for the one supplied snapshot. They cannot add evidence.
// Preserve the exact inner reader. A neutral selector provides the ablation:
// if the control is just as good, don't ascribe the gain to the model.
const stripNoise=String.raw` visible=visible.filter(x=>!/(?:comment|related|recommend|aside|nav|footer|header|author-wrapper|byline|title|profile_container|rich_media_meta|bottom-container|code-snippet__line-index|\.image\b|\.gallery\b|\.frame\b|\.date\b)/i.test(x.path.join(" ")) &&
   (!/^h[1-6]$/i.test(x.tag)||x.path.some(t=>/#js_content|\.rich_media_content/.test(t))));`;
const owner=String.raw` const articles=new Set();
 for(const b of visible){
  const i=b.path.findIndex(t=>/^article\b/.test(t));
  if(i>=0)articles.add(b.ancestry[i]);
 }
 if(articles.size>1||!visible.length)return empty;
 if(p.renderable&&visible.every(x=>!x.text||x.path.some(s=>/skeleton|loading/.test(s))))return {action:"render",take:[]};`;
const copies=String.raw` const groups=new Map(),drop=new Set(),seen=new Set();
 for(const b of visible){
   if(!groups.has(b.group))groups.set(b.group,[]);
   groups.get(b.group).push(b);
 }
 for(const [k,list] of groups){
   if(list.length<2)continue;
   const sig=JSON.stringify(list.map(b=>[b.path,b.text]));
   if(seen.has(sig))drop.add(k);
   seen.add(sig);
 }
 visible=visible.filter(b=>!drop.has(b.group));`;
const hierarchy=String.raw` visible=visible.map(b=>{
   const i=b.path.findIndex(s=>/^article\b|@articleBody\b|@description\b|#detail-desc\b|#js_content\b/.test(s));
   return i<0?b:{...b,group:b.ancestry[i]};
 });`;

export const comparisons=[
  {name:"noise",parts:[stripNoise]},
  {name:"owners",parts:[stripNoise,owner]},
  {name:"mirrors",parts:[stripNoise,owner,copies]},
  {name:"columns",parts:[stripNoise,owner,copies,hierarchy]},
];
export const neutral='function read(p){if(p.gate!=="open")return {action:({login:"login",verify:"verify",unavailable:"refresh_link",transient:"retry"})[p.gate]||"stop",take:[]};return p.blocks.length?{action:"read",take:p.blocks.map((_,i)=>i)}:{action:"insufficient",take:[]}}';

export function adapt(source,spec) {
  const inner=validateSource(source);
  const parameter=inner.slice(parseReader(inner).params[0].start,parseReader(inner).params[0].end);
  // Keep user/model code in its own lexical scope: pass a plain alternate
  // view and explicitly map its decisions back to the original evidence.
  const candidate=[
    'function read(p){',
    ' const original=('+inner+');',
    ' if(p.gate!=="open")return original(p);',
    ' const empty={action:"insufficient",take:[]};',
    ' let visible=p.blocks.map((v,i)=>({...v,sourceIndex:i}));',
    ...spec.parts,
    ' const subset=visible.map(({sourceIndex,...v})=>v);',
    ' const result=original({...p,blocks:subset});',
    ' if(!result||!Array.isArray(result.take))return result;',
    ' return {...result,take:result.take.map(i=>Number.isInteger(i)&&visible[i]?visible[i].sourceIndex:-1)};',
    '}',
  ].join('\n');
  if(!parameter)throw Error("invalid_parameter");
  return validateSource(candidate);
}
