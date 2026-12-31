// The first reader confused a note wrapper with a caption. This reference
// change tests a different decision: find an explicit owner, then consider
// structural article/description evidence. There is no host or network API.
export const scoped={
  name:"Explicit evidence before container",
  difference:"Distinguish the caption element from its note, author and carousel controls.",
  probe:"A note with a caption and one containing only a photo count.",
  reject:"A gallery without an author caption becomes a body or two owners merge.",
  code:`function read(p){
 const none=(action="insufficient")=>({action,take:[]});
 if(p.gate!=="open")return none(({unavailable:"refresh_link",gone:"stop",denied:"stop",transient:"retry",unverified:"stop"})[p.gate]||p.gate);
 if(p.renderable)return none("render");
 const blocks=p.blocks.map((b,i)=>({...b,i,s:b.path.join(" ")})).filter(b=>!/comment|recommend|profile_container|bottom-container|author-wrapper|related|share_content|code-snippet__line-index|aside|footer|nav|reward_area|rich_media_tool|js_pc_qr_code/.test(b.s));
 const owner=p.site==="wx"?/#js_content\\b|\\.rich_media_content\\b|#js_image_desc\\b/:/#detail-desc\\b/;
 const explicit=blocks.filter(b=>owner.test(b.s));
 if(explicit.length){
  const ids=new Set(explicit.map(b=>b.ancestry[b.path.findIndex(v=>owner.test(v))]));
  if(ids.size!==1)return none();
  return {action:"read",take:explicit.map(b=>b.i)};
 }
 const groups=new Map(), roots=new Set();
 for(const b of blocks){
  if(/header|(?:^| )h[1-6]\\b|\\.title\\b|#detail-title|\\.image\\b|\\.date\\b/.test(b.s))continue;
  const ownerIndex=b.path.findIndex(x=>/^article\\b|@articleBody\\b|@description\\b|\\.note-detail\\b|\\.note-content\\b/.test(x));
  if(ownerIndex<0)continue;
  if(!/\\barticle\\b|@articleBody|@description|\\.desc\\b|\\.note-text|\\.post-caption|figcaption/.test(b.s))continue;
  roots.add(b.ancestry[ownerIndex]);
  if(!groups.has(b.group))groups.set(b.group,[]);
  groups.get(b.group).push(b.i);
 }
 if(roots.size!==1)return none();
 const take=[],seen=new Set();
 for(const ids of groups.values()){
  const key=ids.map(i=>p.blocks[i].text).join(" ");
  if(ids.length>1&&seen.has(key))continue;
  seen.add(key);
  take.push(...ids);
 }
 return take.length?{action:"read",take:take.sort((a,b)=>a-b)}:none();
}`,
};
