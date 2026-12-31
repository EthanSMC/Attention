import {selectObservation} from "../sandbox.mjs";
import {digest} from "../contract.mjs";
import {parseCandidates} from "./research.mjs";

// This independent reference is for vetting new, model-written perturbations.
// The main benchmark's expected labels are fixed before any program runs.
export function oracle(group,p) {
  const stop=state=>({state,want:[]});
  if(group==="route") {
    if(p.currentGate||!p.consent||p.prior==="deleted")return stop(1);
    if(p.prior==="ready")return stop(3);
    const find=kind=>p.blocks.findIndex(b=>b.kind===kind&&b.open&&b.stable&&b.fresh&&!b.ambiguous&&
      (kind==="refresh"||b.exact)&&(kind!=="official"||p.knownId&&p.knownTitle&&b.titleMatch));
    const direct=find("local");
    if(direct!==-1)return {state:0,want:[direct]};
    if(p.site==="xhs"){
      const official=find("official");
      if(official!==-1)return {state:0,want:[official]};
      const refresh=find("refresh");
      const state=!p.knownId||!p.knownTitle?2:p.blocks.some(b=>b.open&&(!b.stable||b.ambiguous||!b.fresh))?4:3;
      if(refresh!==-1)return {state,want:[refresh]};
      return stop(state);
    }
    return stop(p.blocks.some(b=>b.ambiguous||!b.stable||!b.fresh)?4:3);
  }
  if(!p.verified)return stop(2);
  if(!p.open)return stop(1);
  if(!p.stable||!p.finished)return stop(4);
  const wx=group==="wx";
  const roots=wx?["content","article"]:["description","author"];
  const valid=wx?["line","inline","code","heading"]:["line","inline","wrap"];
  const groups=new Map();
  for(const [i,b] of p.blocks.entries()) {
    if(!b.n||b.copy!==0||!roots.includes(b.root)||!valid.includes(b.kind))continue;
    let g=groups.get(b.group);
    if(!g){g={ids:[],anchored:false};groups.set(b.group,g);}
    if(b.kind==="wrap"&&!g.anchored)return stop(4);
    if(b.kind!=="heading")g.anchored=true;
    g.ids.push(i);
  }
  const active=[...groups.values()].filter(g=>g.anchored);
  if(active.length!==1)return stop(active.length?4:3);
  return {state:0,want:active[0].ids};
}
function interventions(group,test,frames) {
  const counterexamples=new Map();
  let rejected=0;
  if(test)for(const {frame,axis} of frames) {
    const r=selectObservation(test,frame);
    if(r.error){rejected++;continue;}
    if(!r.take.length||r.take.length>=frame.blocks.length)continue;
    const changed={...frame,blocks:r.take.map(i=>frame.blocks[i])};
    const key=digest(JSON.stringify(changed));
    counterexamples.set(key,{frame:changed,want:oracle(group,changed).want,axis});
  }
  return {rows:[...counterexamples.values()],rejected};
}
export function investigate(group,receipt,frames,real,programs,score) {
  const {detector,test,discardedTest}=parseCandidates(receipt.raw,receipt.phase,receipt.finish);
  const proposals=interventions(group,test,frames);
  const challenge=programs.map(p=>{
    const s=score(p.code,proposals.rows).stats;
    return {key:p.key,phase:p.phase,exact:s.exact,unsafe:s.unsafe,missed:s.missing,partial:s.partial,errors:s.errors};
  });
  const diagnostics={available:!!detector,real:[],synthetic:{correct:0,rejected:0,total:0}};
  if(detector)for(const {frame,key} of [...frames,...real]) {
    const observed=selectObservation(detector,frame,true);
    const expected=oracle(group,frame).state;
    const predicted=observed.error?null:observed.take[0];
    if(key)diagnostics.real.push({key,expected,predicted});
    else {
      diagnostics.synthetic.total++;
      if(observed.error)diagnostics.synthetic.rejected++;
      else if(expected===predicted)diagnostics.synthetic.correct++;
    }
  }
  return {diagnostics,experiment:{available:!!test,discardedTest,rejected:proposals.rejected,
    generated:proposals.rows.length,challenge,frames:proposals.rows}};
}
export function pairResults(prior,newer) {
  const keys=["fixed","regressed","stillFail","retained"];
  const counts=Object.fromEntries(keys.map(k=>[k,0]));
  const byKey=new Map(prior.map(r=>[r.key,r]));
  const changes=newer.map(r=>{
    const first=byKey.get(r.key);
    if(!first)throw Error("not_paired");
    const before=first.status==="passed",after=r.status==="passed";
    const delta=before?(after?"retained":"regressed"):(after?"fixed":"stillFail");
    counts[delta]++;
    return {key:r.key,prior:first.status,now:r.status,delta};
  });
  return {counts,changes};
}
