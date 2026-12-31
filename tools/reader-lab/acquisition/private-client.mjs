// Used with the owner's already-open official search UI. No API, URL
// navigation, login or cookie access. The client owns the visible card
// handle and must reject a stale click. The only lookup key is a title.
import {officialCard,officialNoteId} from "./capture.mjs";

export function officialClient({showResults,openVerifiedCard,observe,release}) {
  if([showResults,openVerifiedCard,observe,release].some(fn=>typeof fn!=="function"))
    throw Error("incomplete_client");
  return {
    async results(title){
      const {gate,cards}=await showResults(title);
      return {gate,cards:gate?[]:cards};
    },
    async inspect(_position,expected) {
      const list=await showResults(expected.title);
      if(list.gate)throw Error("current_gate");
      const pos=officialCard(expected,list.cards);
      if(pos===null)throw Error("official_no_match");
      const handle=list.cards[pos].handle;
      if(!handle)throw Error("source_changed");
      const screen=await openVerifiedCard(handle,expected.id);
      try {
        const first=await observe(screen);
        if(first.blocked||officialNoteId(first.location)!==expected.id)throw Error("source_changed");
        const second=await observe(screen);
        if(second.blocked||officialNoteId(second.location)!==expected.id)throw Error("source_changed");
        return {first,second,mediaVisible:first.mediaVisible===true&&second.mediaVisible===true};
      }finally{await release(screen);}
    }
  };
}

// Input is the single verified author's accessible caption region. Every
// continuation is kept, including unnumbered lines inside one text node.
// Feed, controls and footer are never treated as caption continuations.
export function authorRegion(nodes) {
  const author=[];
  let ended=false;
  for(const node of nodes){
    if(ended)break;
    if(!node.visible)continue;
    if(["time","footer","comments"].includes(node.role)){ended=true;break;}
    if(node.role==="topic"){author.push({role:"topic",visible:true});continue;}
    if(node.role==="line"){
      if(typeof node.value!=="string")throw Error("invalid_caption");
      author.push({role:"text",value:node.value,visible:true});continue;
    }
    if(node.role==="continuation"){
      const last=author.at(-1);
      if(!last||last.role!=="text"||typeof node.value!=="string")throw Error("ambiguous_caption");
      last.value+="\n"+node.value;continue;
    }
    if(!["break","container"].includes(node.role))throw Error("unexpected_node");
  }
  if(!ended)throw Error("missing_boundary");
  return {author,boundary:ended};
}

// Owner-side DOM adapter for an already verified, visible detail page.
// This function reads a single author region and never returns a source
// address, identifier, href, profile, comments or application state.
export function visibleNoteRegion(doc=globalThis.document) {
  const visible=e=>{
    if(!e.getClientRects().length)return false;
    for(let n=e;n;n=n.parentElement){
      const style=doc.defaultView.getComputedStyle(n);
      if(n.hidden||n.getAttribute("aria-hidden")==="true"||style.display==="none"||
        style.visibility!=="visible"||Number(style.opacity)===0)return false;
    }
    return true;
  };
  const all=selector=>[...doc.querySelectorAll(selector)].filter(visible);
  if(all(".login-modal,.login-container,.login-mask,.error-wrapper,.captcha-container,.verify-mask,.paywall").length)
    return {blocked:true};
  const roots=all(".note-content #detail-desc,.note-content .desc,.note-detail .note-desc")
    .filter(el=>!el.parentElement?.closest("#detail-desc,.note-content .desc,.note-detail .note-desc"));
  if(roots.length!==1)return null;
  const root=roots[0],owner=root.closest(".note-content,.note-detail");
  if(!owner||root.closest(".comments-container,.comment-item,.related-notes,.recommend-container,aside,nav"))return null;
  const titles=[...owner.querySelectorAll("#detail-title,.note-title,.title")].filter(visible)
    .filter(t=>!root.contains(t));
  if(titles.length>1)return null;
  const clean=t=>t.normalize("NFKC").replace(/[\s\u200b\ufeff]+/gu,"");
  const author=[];
  let full="",n=0,segment="";
  function finish() {
    if(clean(segment))author.push({role:"text",value:segment.trim(),visible:true});
    segment="";
  }
  const cursor=doc.createTreeWalker(root,5);
  const range=doc.createRange();
  for(let node=cursor.nextNode();node;node=cursor.nextNode()){
    if(++n>12000)return null;
    if(node.nodeType===1){
      if(!visible(node))continue;
      if(node.matches("aside,footer,button,form,.comment-item,[role=button],.comments-container,.recommend-container"))
        return null;
      if(node.tagName==="BR"||node.tagName==="P")finish();
      continue;
    }
    const parent=node.parentElement;
    if(!parent||!visible(parent)||parent.closest("script,style,noscript,svg,template"))continue;
    range.selectNodeContents(node);
    if(![...range.getClientRects()].some(r=>r.width>0&&r.height>0))continue;
    full+=node.data;
    if(parent.closest("a.tag,.note-topic,[data-type=topic]")&&node.data.trim().startsWith("#")){
      finish();
      author.push({role:"topic",visible:true});continue;
    }
    segment+=node.data;
  }
  finish();
  if(clean(full)!==clean(root.innerText)||clean(full).length>32000)return null;
  const expanded=!/(?:展开全文|点击展开|…|\.{3})\s*$/u.test(root.innerText);
  return {heading:titles[0]?.innerText?.trim()??"",author,expanded,blocked:false,visible:true,boundary:true};
}

export async function readVisibleNote(page,expected) {
  const current=page.url();
  if(!expected.id||officialNoteId(current)!==expected.id)throw Error("identity");
  const region=await page.evaluate(visibleNoteRegion);
  if(page.url()!==current)throw Error("source_changed");
  if(region?.blocked)throw Error("current_gate");
  if(!region||!region.heading)throw Error("unverified_note");
  // Retain only the verified identity. Never transfer a signed link.
  return {...region,location:"https://www.xiaohongshu.com/explore/"+expected.id};
}
