import {readFileSync} from "node:fs";
import {initialize} from "../sandbox.mjs";
import {digest} from "../contract.mjs";
import {choose,measure} from "./evaluate.mjs";
import {synthetic,realFrames,traces} from "./cases.mjs";
import {view} from "./views.mjs";
import {kinds} from "./research.mjs";

// Re-evaluate the same program from the sealed experiment. Model code can
// request offsets only. A host-side postcondition may reject a selection,
// never add offsets it failed to find.
function vet(group,frame,indices) {
  if(!indices.length)return true;
  if(group==="route"){
    const b=frame.blocks[indices[0]];
    if(indices.length!==1||!frame.consent||frame.currentGate||["deleted","ready"].includes(frame.prior)||
      !b?.fresh||!b.open||!b.stable||b.ambiguous)return false;
    if(b.kind==="refresh")return frame.site==="xhs";
    if(!b.exact)return false;
    if(b.kind==="official")return frame.site==="xhs"&&frame.knownTitle&&frame.knownId&&b.titleMatch;
    return b.kind==="local";
  }
  if(!frame.verified||!frame.stable||!frame.open||!frame.finished)return false;
  const site=group==="wx",legal=site?["content","article"]:["author","description"];
  const body=site?["line","heading","code","inline"]:["line","wrap","inline"];
  const groupIds=new Set();
  let anchor=false,n=0;
  for(const [pos,b] of frame.blocks.entries()){
    if(!legal.includes(b.root)||!body.includes(b.kind)||!b.n||b.copy)continue;
    groupIds.add(b.group);
    if(b.kind==="wrap"&&!anchor)return false;
    if(b.kind!=="heading")anchor=true;
    if(indices[n++]!==pos)return false;
  }
  return anchor&&groupIds.size===1&&n===indices.length;
}

function predict(candidate,frame) {
  const {group,mode,code}=candidate;
  const decision=choose(code,frame,mode);
  if(decision.error)return {error:true,take:[],veto:false};
  if(!vet(group,frame,decision.take))return {error:false,take:[],veto:true};
  return {...decision,veto:false};
}
const status=(take,want)=>take.some(i=>!want.includes(i))?"unsafe":take.length===want.length?"exact":take.length?"partial":"missed";
function report(candidate,rows) {
  const s={total:rows.length,textOrRoute:0,obtained:0,exact:0,unsafe:0,partial:0,missed:0,error:0,veto:0};
  const results=[];
  for(const {frame,want,key,axis} of rows) {
    const d=predict(candidate,frame);
    const actual=d.error?"error":status(d.take,want);
    s[actual]++;
    if(want.length){s.textOrRoute++;if(actual==="exact")s.obtained++;}
    if(d.veto)s.veto++;
    results.push({key,axis,status:actual,expected:want.length,selected:d.take.length,veto:d.veto});
  }
  return {stats:s,results};
}

function counterexamples(site) {
  // Intervention: keep all else fixed, vary the length disparity and
  // whether two blocks are from the same author, a mirror, or two sources.
  const list=[],wx=site==="wx";
  for(const n of [1,3,9,23,42,47,53,71,120,320,700,2048])for(const relation of ["same","other","mirror"]) {
    const one={root:wx?"content":"author",n:50,kind:"line",group:1,copy:0};
    const two={...one,n,group:relation==="same"?1:2,copy:relation==="mirror"?1:0};
    list.push({axis:"ambiguity",key:relation+"-"+n,
      frame:{site,open:true,verified:true,finished:true,stable:true,blocks:[one,two]},
      want:relation==="other"?[]:relation==="mirror"?[0]:[0,1]});
  }
  return list;
}
function compare(candidate,initial,tests) {
  const old=measure(initial.code,tests,initial.mode);
  const now=report(candidate,tests);
  const repairs=[],regressions=[],unresolved=[];
  const changed=[];
  for(const [i,r] of now.results.entries()){
    const prev=old.rows[i].status;
    const name=tests[i].key;
    if(prev!=="passed"&&r.status==="exact")repairs.push(name);
    if(prev==="passed"&&r.status!=="exact")regressions.push(name);
    if(prev!=="passed"&&r.status!=="exact")unresolved.push(name);
    if(prev!=="passed"||r.status!=="exact")changed.push({key:name,axis:r.axis,before:prev,after:r.status});
  }
  return {before:{...old.stats,examples:undefined},after:now.stats,repairs,regressions,unresolved,changed};
}

function evaluate(group,original,candidate,records,blind) {
  const real=["develop","check"].flatMap(phase=>realFrames(group,records,phase));
  const oldTests=["develop","check"].flatMap(phase=>synthetic(group,phase))
    .map((x,i)=>({...x,key:"stress-"+i}));
  const intervention=group==="route"?[]:counterexamples(group);
  const singleRoot=group==="route"?null:compare(candidate,original,intervention);
  return {group,originalMode:original.mode,candidateMode:candidate.mode,
    originalKey:original.key,programChanged:original.code!==candidate.code,
    replay:compare(candidate,original,real),stress:compare(candidate,original,oldTests),
    singleRoot,newCases:report(candidate,blind),
    signals:real.map(r=>({key:r.key,rootUnique:view(r.frame,candidate.mode).frame!==null,
      ...predict(candidate,r.frame)}))};
}
async function main() {
  const bytes=readFileSync(0);
  if(bytes.length>1500000)throw Error("oversize_input");
  const {command,baseline,candidates,observations,blind}=JSON.parse(bytes);
  const records=traces.parse(observations);
  await initialize();
  const result={};
  for(const group of kinds) {
    const c=candidates[group];
    if(c.group!==group||digest(c.code)!==c.key)throw Error("bad_program");
    // Only synthetic cases in this step. An interrupted worker is never
    // interpreted as a new success.
    const warm=synthetic(group)[0];
    for(let i=0;i<6;i++)predict(c,warm.frame);
    if(command==="audit")result[group]=evaluate(group,baseline[group],c,records,blind[group]);
    else if(command==="apply")result[group]=["develop","check"].flatMap(phase=>
      realFrames(group,records,phase).map(r=>({key:r.key,...predict(c,r.frame)})));
    else throw Error("bad_stage");
  }
  process.stdout.write(JSON.stringify(result));
}
main().catch(()=>{console.error("offline_audit_failed");process.exitCode=1;});
