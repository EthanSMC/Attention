import {z} from "zod";
const int=z.number().int().min(0).max(100000);
const item=z.object({
  key:z.string().regex(/^[A-Z][0-9]{2,4}$/u), alias:z.string().regex(/^[A-Z][0-9]{2,4}$/u).optional(),
  site:z.enum(["wx","xhs"]),partition:z.enum(["develop","check"]),
  server:z.enum(["verification_required","login_required","source_not_found"]),
  lines:z.array(int.positive()).max(480),stable:z.boolean(),matched:z.boolean(),
  channel:z.enum(["visible","app_only","landing_no_identity"]),
  priorChars:int.optional(),priorAgreement:z.boolean().optional(),excludes:int.optional(),
  visited:z.string().datetime().optional(),videoSeconds:int.optional(),pageCount:int.optional(),tags:int.max(20).optional(),
}).strict();
export const traces=z.object({version:z.literal(1),content:z.literal("visible_structure_only"),rows:z.array(item).min(1).max(1000)}).strict()
  .superRefine(({rows},ctx)=>{
    const seen=new Map(rows.map(r=>[r.key,r]));
    const reject=()=>ctx.addIssue({code:"custom",message:"unbound_observation"});
    if(seen.size!==rows.length)reject();
    for(const r of rows) {
      const a=seen.get(r.alias);
      if(r.alias&&(!a||a.alias||a.partition!==r.partition||a.site!==r.site||a.matched!==r.matched||
          a.stable!==r.stable||a.tags!==r.tags||a.videoSeconds!==r.videoSeconds||a.pageCount!==r.pageCount||
          JSON.stringify(a.lines)!==JSON.stringify(r.lines))) reject();
      if(r.lines.length&&(!r.stable||!r.matched))reject();
      if((r.site==="wx")!==(r.channel==="visible")||r.channel==="landing_no_identity"&&r.matched)reject();
    }
  });

const option=(kind,rest={})=>({kind,fresh:true,exact:kind!=="refresh",stable:true,
  titleMatch:kind!=="refresh",ambiguous:false,open:true,...rest});
const route=(site,prior,blocks,extra={})=>({site,prior,knownId:true,knownTitle:true,
  currentGate:false,consent:true,blocks,...extra});
const field=(kind,n=0,root="page",group=0,copy=0)=>({kind,root,group,n,copy});
const body=(site,blocks,extra={})=>({site,stable:true,verified:true,finished:true,open:true,blocks,...extra});
const row=(axis,frame,want,key=null)=>({axis,frame,want,key});

// Attested lengths are measured observations. No user text, headings,
// handles, URLs or full identities are needed to replay a selection.
export function realFrames(group,input,partition) {
  const {rows}=traces.parse(input);
  if(!["develop","check"].includes(partition))throw Error("partition");
  return rows.filter(r=>r.partition===partition&&(group==="route"||r.site===group)).map(r=>{
    const wx=r.site==="wx";
    if(group==="route") {
      const prior=wx?"verify":r.server==="login_required"?"login":"unavailable";
      const options=wx?[]:[option("local",{exact:false,open:false,stable:false,titleMatch:false})];
      if(r.matched&&r.stable)options.push(option(wx?"local":"official"));
      else if(!wx)options.push(option("refresh"));
      return row(wx?"gated":r.matched?"stale":"identity",route(r.site,prior,options,
        {knownId:r.matched,knownTitle:r.matched}),options.length?[options.length-1]:[],r.key);
    }
    if(!r.matched)return row("identity",body(r.site,[],{verified:false,open:false,stable:false}),[],r.key);
    const root=wx?"content":"author";
    // Only presence is kept for metadata. A masked nonempty link is still
    // nonempty, so a reader accidentally selecting it will fail evaluation.
    const header=[field("title",1)];
    if(!wx)header.push(field("titleCopy",1));
    const lines=r.lines.map((n,i)=>field(i&&!wx?"wrap":"line",n,root,1));
    const tags=Array.from({length:r.tags??0},()=>field("topic",1,root,1));
    const frame=body(r.site,[...header,...lines,...tags],{stable:r.stable,verified:r.matched});
    return row(wx?"long":lines.length?"inline":"media",frame,lines.map((_,i)=>i+header.length),r.key);
  });
}

function testRoute(scale) {
  const examples=[];
  const add=(site,prior,opts,want,axis,over={})=>{
    const rotate=scale%2===0;
    const ordered=rotate?opts:opts.slice().reverse();
    const expected=want<0?[]:[rotate?want:opts.length-1-want];
    examples.push(row(axis,route(site,prior,ordered,over),expected));
  };
  const good=option("local"), official=option("official"), share=option("refresh");
  for(const [k,bad,axis] of [["fresh",false,"stale"],["exact",false,"identity"],
    ["open",false,"gated"],["ambiguous",true,"ambiguity"],["stable",false,"changes"]]){
    add("wx","verify",[{...good,[k]:bad}],-1,axis);
    add("xhs","unavailable",[{...official,[k]:bad},share],1,axis);
    add("xhs","login",[{...official,[k]:bad},good],1,axis);
  }
  add("xhs","landing",[share],0,"missing",{knownId:false,knownTitle:false});
  add("xhs","unavailable",[share,official],1,"agreement");
  add("xhs","verify",[official,good,share],1,"mixed");
  add("xhs","unavailable",[official,share],1,"identity",{knownId:false});
  add("xhs","login",[official],-1,"identity",{knownTitle:false});
  add("xhs","unavailable",[{...official,titleMatch:false}],-1,"identity");
  add("wx","verify",[official,share],-1,"identity");
  add("wx","none",[good],0,"agreement");
  add("xhs","login",[share,{...good,exact:false}],0,"identity",{knownId:false});
  for(const site of ["wx","xhs"]) {
    for(const [prior,axis,cfg] of [["ready","duplicate",{}],["deleted","authority",{}],
      ["verify","gated",{currentGate:true}],["none","authority",{consent:false}]]) {
      add(site,prior,[good,share,official],-1,axis,cfg);
    }
    add(site,"none",[],-1,"missing");
  }
  return examples;
}

function testBody(site,scale) {
  const wx=site==="wx", root=wx?["content","article"][scale%2]:["author","description"][scale%2];
  const code=scale+3, other=code+30;
  const text=(kind,n=23,group=code,copy=0)=>field(kind,n,root,group,copy);
  const line=text("line",43+scale);
  const follow=text(wx?"inline":"wrap",2+scale);
  const noise=[field("title",16),field("comment",45,"card"),field("line",200,"card")];
  const examples=[];
  const add=(axis,blocks,want,extra={})=>{
    const prefix=noise.slice(0,(scale+1)%4);
    examples.push(row(axis,body(site,[...prefix,...blocks,...noise.slice(prefix.length)],extra),want.map(i=>i+prefix.length)));
  };
  for(const flag of ["open","stable","verified","finished"]) {
    add(({open:"gated",stable:"changes",verified:"identity",finished:"partial"})[flag],[line,follow],[],{[flag]:false});
  }
  add("missing",[],[]);
  add("agreement",[line,follow],[0,1]);
  add("ambiguity",[line,text("line",42,other)],[]);
  add("duplicate",[line,follow,text("line",43+scale,other,1),text(follow.kind,follow.n,other,1)],[0,1]);
  add("duplicate",[line,line,follow],[0,1,2]);
  add("metadata",[text("heading"),text("title"),text("media"),text("topic")],[]);
  add("sparse",[text("line",wx?87:5)],[0]);
  add("metadata",[text("time"),text("title"),line,text("control"),follow,text("ad"),text("comment")],[2,4]);
  add("noise",[text("counter"),text("line",0),line,text("time")],[2]);
  add("long",Array.from({length:127+scale},(_,i)=>text(i?follow.kind:"line",1+i%51)),
    Array.from({length:127+scale},(_,i)=>i));
  add("mixed",[field("line",85,"page"),text("inline",8),line],[1,2]);
  if(wx){
    add("inline",[text("heading",5),line,text("code",3),text("counter"),text("code",6)],[0,1,2,4]);
    add("geometry",[line,text("heading"),text("line",7),text("inline",2)],[0,1,2,3]);
    add("media",[text("media"),text("control"),line,text("media")],[2]);
    add("authority",[field("line",200,"card"),field("comment",350,"page")],[]);
    add("noise",[text("heading",7),text("control"),text("line",0)],[]);
  }else{
    add("inline",[line,text("blank",0),follow,text("topic"),follow],[0,2,4]);
    add("inline",[text("wrap"),text("topic")],[]);
    add("media",[text("media"),text("titleCopy"),text("topic"),text("time")],[]);
    add("media",[text("media"),text("titleCopy"),line,text("time")],[2]);
    add("media",[text("topic"),line,text("topic"),text("inline",2)],[1,3]);
    add("geometry",[text("inline",6),text("wrap",8)],[0,1]);
    add("sparse",[text("line",3),text("titleCopy"),text("time")],[0]);
  }
  return examples;
}

export function synthetic(group,partition="develop",probe) {
  if(!["route","wx","xhs"].includes(group))throw Error("invalid_task");
  const sizes=partition==="develop"?[0,1]:[6,9];
  const rows=sizes.flatMap(size=>group==="route"?testRoute(size):testBody(group,size));
  if(!probe)return rows;
  const subset=rows.filter(r=>r.axis===probe);
  return subset.length?subset:rows.filter(r=>r.axis==="agreement");
}
