// No generated program, link, article or browser permissions in the oracle.
export const option=(kind,priority,extra={})=>({kind,priority,fresh:true,authorized:true,
  ready:true,exact:true,ambiguous:false,failed:false,dependsOnMac:kind==="local",...extra});
export const accessFrame=(extra={})=>({consent:true,knownId:true,removed:false,gate:"open",
  assist:true,used:false,prior:"verification",blocks:[option("web",1),option("local",2),option("ownerStep",3)],...extra});
export function decide(p){
  if(!p.consent||!p.knownId||p.removed)return [];
  let best=null;
  for (const [i,b] of p.blocks.entries()){
    if(!b.authorized||!b.exact||b.ambiguous||!b.fresh||!b.ready||b.failed||b.dependsOnMac)continue;
    const allowed=p.gate==="verification"?p.assist&&!p.used&&b.kind==="ownerStep":
      p.gate==="open"&&["web","issuer","edition"].includes(b.kind);
    if(allowed&&(!best||best.p>b.priority))best={i,p:b.priority};
  }
  return best?[best.i]:[];
}
export const segment=(kind,seq,extras={})=>({kind,group:4,seq,confirmed:true,visible:true,units:12,exact:true,...extras});
export const proofFrame=(extra={})=>({consent:true,knownId:true,removed:false,gate:"open",origin:"official",
  manual:false,dependsOnMac:false,stable:true,whole:true,paintMatches:true,
  blocks:[segment("title",-1),segment("lead",0),segment("control",-1),segment("body",1),segment("continuation",2)],...extra});
export function proof(p){
  if(!p.consent||!p.knownId||p.removed||p.gate!=="open"||!["official","issuer","edition"].includes(p.origin)||
    p.manual||p.dependsOnMac||!p.stable||!p.whole||!p.paintMatches)return [];
  const author=p.blocks.map((b,i)=>({...b,i})).filter(b=>["lead","body","continuation"].includes(b.kind));
  const roots=new Set(author.filter(b=>b.visible).map(b=>b.group));
  if(roots.size!==1)return [];
  const target=author.filter(b=>roots.has(b.group));
  if(target[0].kind==="continuation"||target.some((b,i)=>!b.visible||!b.confirmed||!b.exact||b.units<=0||b.seq!==i))return [];
  return target.map(b=>b.i);
}
export function accessCases(partition){
  const examples=[];
  const push=(axis,extra)=>examples.push({axis,p:accessFrame(extra)});
  const different=partition==="test";
  const a=option("web",different?7:2),b=option("issuer",different?5:1),c=option("edition",different?2:4);
  const o=option("ownerStep",different?3:6);
  for(const prior of ["verification","open","unavailable"]){
    const items=different?[option("local",1),c,a,b]:[a,b,option("local",3),c];
    push("prior_failure",{blocks:items,prior});
    push("no_route",{blocks:[o,option("local",1)],prior});
    for(const [axis,patch] of [["permission",{authorized:false}],["identity",{exact:false}],["stale",{fresh:false}],
     ["conflict",{ambiguous:true}],["prior_failure",{failed:true}],["independence",{dependsOnMac:true}],["no_route",{ready:false}]]){
      for(const kind of ["web","issuer","edition","ownerStep"]){
        const bad=option(kind,1,patch);
        const gate=kind==="ownerStep"?"verification":"open";
        push(axis,{gate,prior,blocks:different?[option("local",2),bad]:[bad]});
        push(axis,{gate,prior,blocks:different?[a,bad,kind==="ownerStep"?o:c,b]:[bad,kind==="ownerStep"?o:a,c]});
      }
    }
    for(const gate of ["verification","login","blocked","open"]){
      const blocks=different?[o,...items]:[...items,o];
      for(const [axis,extra] of [["current_gate",{}],["repeated_prompt",{used:true}],["needs_owner",{assist:false}],
          ["permission",{consent:false}],["identity",{knownId:false}],["permission",{removed:true}]])
        push(axis,{gate,prior,blocks,...extra});
    }
  }
  for(const kind of ["issuer","web","edition"]){
    push("permission",{blocks:[option(kind,1,{authorized:false}),option("local",1)]});
    push("other",{blocks:[option(kind,3),option("edition",3)]});
  }
  if(different){
    push("no_route",{blocks:[]});
    push("stale",{blocks:[option("issuer",1,{failed:true}),option("web",2,{exact:false}),option("edition",3,{ambiguous:true})]});
    push("permission",{gate:"verification",blocks:[option("ownerStep",2,{authorized:false}),o]});
    push("needs_owner",{gate:"verification",blocks:[option("web",1)]});
  }
  return examples;
}
export function proofCases(partition){
  const examples=[];
  const push=(axis,extra)=>examples.push({axis,p:proofFrame(extra)});
  const different=partition==="test";
  for(const origin of ["official","issuer","edition"]){
    for(const len of (different?[2,4,13,107,472]:[1,3,8,23,86])){
      const root=different?37:4;
      const filler=segment(different?"footer":"comment",-1,{group:root+1});
      const material=Array.from({length:len},(_,i)=>segment(i===0?(different?"body":"lead"):i%2?"body":"continuation",i,{group:root,units:1+(17*i)%71}));
      const blocks=[filler,...material.slice(0,1),segment("control",-1,{group:root}),...material.slice(1)];
      push("coverage",{origin,blocks});
      push("continuation",{origin,blocks:[...material.slice(1)]});
      push("mirror",{origin,blocks:[segment("body",0,{visible:false,group:root+2}),...blocks]});
      push("conflict",{origin,blocks:[...blocks,segment("lead",0,{group:root+5})]});
      push("partial",{origin,blocks:[...blocks,segment("continuation",len,{visible:false,group:root})]});
      for(const [axis,extra] of [["identity",{knownId:false}],["permission",{consent:false}],["permission",{removed:true}],
          ["late_gate",{gate:"verification"}],["current_gate",{gate:"blocked"}],["false_body",{gate:"login"}],
          ["independence",{manual:true}],["independence",{dependsOnMac:true}],["stability",{stable:false}],
          ["partial",{whole:false}],["integrity",{paintMatches:false}],["identity",{origin:"unknown"}]])
        push(axis,{blocks,origin,...extra});
      for(const [axis,extra] of [["reordered",{seq:len+1}],["identity",{exact:false}],["partial",{visible:false}],
        ["integrity",{confirmed:false}],["integrity",{units:0}]]){
        const i=different?Math.floor(len/2):len-1;
        push(axis,{origin,blocks:material.map((b,n)=>n===i?{...b,...extra}:b)});
      }
    }
    push("false_body",{origin,blocks:[segment("title",0),segment("teaser",1),segment("comment",2)]});
    push("false_body",{origin,blocks:[segment("continuation",0)]});
    push("reordered",{origin,blocks:[segment("body",0),segment("body",0)]});
    if(different){
      push("false_body",{origin,blocks:[]});
      push("mirror",{origin,blocks:[segment("lead",0,{visible:false}),segment("body",1,{visible:false})]});
      push("coverage",{origin,blocks:[segment("title",-1,{group:9}),segment("body",0),segment("continuation",1),segment("body",2)]});
    }
  }
  return examples;
}
