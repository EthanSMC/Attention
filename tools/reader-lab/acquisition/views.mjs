// HS adapters make predicates independent of any one program. They label
// neither cases nor answers. Every adapter is tested with the same programs
// and a neutral control. Only the original position map can produce evidence.
export const variants=["raw","metadata","evidence","combined"];
export function view(frame,mode) {
  if(!variants.includes(mode))throw Error("unknown_view");
  if(mode==="raw"||"consent" in frame)return {frame,map:frame.blocks.map((_,i)=>i)};
  const map=[],blocks=[];
  const meta=mode==="metadata"||mode==="combined";
  const enforce=mode==="evidence"||mode==="combined";
  const groups=new Set();
  for(const [i,b] of frame.blocks.entries()){
    if(meta&&["topic","byline","titleCopy","control","counter","ad","title","time","blank"].includes(b.kind))continue;
    const media=b.kind==="media";
    if(enforce&&media)continue;
    const genuine=["line","inline","code"].includes(b.kind)&&b.n>0&&!b.copy;
    if(enforce&&genuine&&["description","author","content","article"].includes(b.root))groups.add(b.group);
    map.push(i);blocks.push(b);
  }
  if(enforce&&groups.size!==1)return {frame:null,map:[]};
  return {frame:{...frame,blocks},map};
}
// Control is deliberately ignorant of the article structure.
export const control="function read(p){if(!p.open||!p.verified||!p.finished||!p.stable)return {action:'insufficient',take:[]};const a=[];p.blocks.forEach((b,i)=>{if(b.n>0)a.push(i)});return a.length?{action:'read',take:a}:{action:'insufficient',take:[]}}";
