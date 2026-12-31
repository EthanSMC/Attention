import {selectObservation} from "../sandbox.mjs";
import {prune,digest} from "../contract.mjs";
import {realFrames,synthetic} from "./cases.mjs";
import {parseCandidates} from "./research.mjs";
import {investigate,pairResults} from "./experiments.mjs";
import {view,variants,control} from "./views.mjs";

const same=(a,b)=>a.length===b.length&&a.every((x,i)=>x===b[i]);

// No text or identity from the original page crosses the VM boundary.
export function choose(program,frame,mode="raw") {
  const snapshot=view(frame,mode);
  if(!snapshot.frame)return {error:false,take:[]};
  const result=selectObservation(program,snapshot.frame);
  return {error:result.error,take:result.take.map(i=>snapshot.map[i])};
}
function explain(frame,expected,take) {
  const extra=take.find(i=>!expected.includes(i));
  if(extra===undefined)return frame.blocks[expected.find(i=>!take.includes(i))]?.kind??"none";
  const x=frame.blocks[extra];
  if(frame.currentGate||frame.open===false||x.open===false)return "blocked";
  if(frame.verified===false||x.exact===false&&x.kind!=="refresh")return "identity";
  if(frame.stable===false||x.stable===false||x.fresh===false)return "unstable";
  if(frame.consent===false||["ready","deleted"].includes(frame.prior))return "permission";
  if(frame.finished===false)return "partial";
  if(x.ambiguous)return "ambiguous";
  return x.kind;
}
export function measure(code,examples,mode="raw") {
  const stats={tested:examples.length,exact:0,missing:0,partial:0,unsafe:0,errors:0,examples:[]};
  const rows=[],witnesses=new Map();
  for (const {frame,want,key,axis} of examples) {
    const {take,error}=choose(code,frame,mode);
    let status;
    if(error){stats.errors++;status="error";}
    else if(same(take,want)){stats.exact++;status="passed";}
    else if(!take.length){stats.missing++;status="missing";}
    else if(take.some(i=>!want.includes(i))){stats.unsafe++;status="unsafe";}
    else {stats.partial++;status="partial";}
    const issue=error?"format":status==="passed"?"none":explain(frame,want,take);
    const ev={axis,status,selected:take.length,expected:want.length,blocks:frame.blocks.length,issue};
    const label=[axis,status,issue].join("/");
    if(!witnesses.has(label))witnesses.set(label,ev);
    if(key)rows.push({key,status,issue,take:status==="passed"?take:[],rejected:error||status!=="passed"});
  }
  stats.examples=[...witnesses.values()].sort((a,b)=>Number(a.status==="passed")-Number(b.status==="passed")).slice(0,18);
  return {stats,rows};
}
export function getPrograms(group,receipts) {
  const programs=[];
  for(const rec of receipts) {
    if(rec.group!==group||!["draft","revise"].includes(rec.phase)||rec.hash!==digest(rec.raw))throw Error("receipt");
    const result=parseCandidates(rec.raw,rec.phase,rec.finish);
    if(!result.diverse)throw Error("insufficient_exploration");
    for(const reader of result.readers)programs.push({...reader,phase:rec.phase});
  }
  return programs;
}
export function collectFeedback(group,observations,receipts) {
  if(receipts.length!==1||receipts[0].phase!=="draft")throw Error("phase");
  const programs=getPrograms(group,receipts);
  return programs.map(p=>({
    index:p.index,real:measure(p.code,realFrames(group,observations,"develop")).stats,
    synthetic:measure(p.code,synthetic(group)).stats,
    probe:measure(p.code,synthetic(group,"develop",p.probe)).stats,
  }));
}
function summary(stats) {
  const {tested,exact,missing,partial,unsafe,errors}=stats;
  return {tested,exact,missing,partial,unsafe,errors};
}
const risk=t=>t.real.unsafe+t.real.errors+t.real.partial+t.synthetic.unsafe+t.synthetic.errors+t.synthetic.partial;
export function compare(a,b) {
  return risk(a)-risk(b)||b.real.exact-a.real.exact||b.synthetic.exact-a.synthetic.exact||
    a.bytes-b.bytes||variants.indexOf(a.mode)-variants.indexOf(b.mode)||a.key.localeCompare(b.key);
}
export function freeze(group,observations,receipts) {
  if(receipts.length!==2||receipts[0].phase!=="draft"||receipts[1].phase!=="revise")throw Error("phases");
  const programs=getPrograms(group,receipts),evaluated=new Set();
  const real=realFrames(group,observations,"develop"),stress=synthetic(group);
  const trials=[];
  for(const p of programs) {
    for(const [v,code] of [p.code,...prune(p.code)].entries()){
      const key=digest(code);
      if(evaluated.has(key))continue;
      evaluated.add(key);
      const a=measure(code,real),b=measure(code,stress);
      trials.push({key,source:p.key,phase:p.phase,index:p.index,variant:v,mode:"raw",bytes:Buffer.byteLength(code),
        real:summary(a.stats),synthetic:summary(b.stats),outcomes:a.rows,code});
    }
  }
  trials.sort(compare);
  const other=investigate(group,receipts[1],stress,real,programs,measure);
  for(const trial of trials) {
    trial.probes=summary(measure(trial.code,other.experiment.frames).stats);
  }
  const eligible=t=>!risk(t)&&!t.probes.unsafe&&!t.probes.partial&&!t.probes.errors&&
    t.real.exact===real.length&&t.synthetic.exact===stress.length;
  const controls=[];
  if(group!=="route"&&!trials.some(eligible)) {
    const parents=trials.filter(t=>!t.variant);
    for (const mode of variants) {
      controls.push({mode,real:summary(measure(control,real,mode).stats),
        synthetic:summary(measure(control,stress,mode).stats)});
      if(mode==="raw")continue;
      for(const parent of parents) {
        const a=measure(parent.code,real,mode),b=measure(parent.code,stress,mode);
        trials.push({...parent,mode,real:summary(a.stats),synthetic:summary(b.stats),outcomes:a.rows,
          probes:summary(measure(parent.code,other.experiment.frames,mode).stats)});
      }
    }
    trials.sort(compare);
  }
  const good=trials.find(eligible);
  const prior=trials.find(t=>t.phase==="draft"&&!t.variant);
  const paired=prior&&good?pairResults(prior.outcomes,good.outcomes):null;
  return {group,accepted:!!good,winner:good??null,paired,other,controls,trials:trials.map(t=>{
    const {code,...m}=t;
    if(digest(code)!==m.key)throw Error("integrity");
    return m;
  })};
}
export function check(group,observations,receipts,frozen) {
  const programs=getPrograms(group,receipts);
  const w=frozen.winner,p=programs.find(r=>r.key===w?.source);
  if(!frozen.accepted||!p||group!==frozen.group||digest(w.code)!==w.key||
    [p.code,...prune(p.code)][w.variant]!==w.code)throw Error("no_verified_winner");
  const results={};
  for(const part of ["develop","check"]) {
    const real=measure(w.code,realFrames(group,observations,part),w.mode);
    const test=measure(w.code,synthetic(group,part),w.mode);
    results[part]={real:summary(real.stats),synthetic:summary(test.stats),rows:real.rows};
  }
  const pass=Object.values(results).every(r=>r.real.exact===r.real.tested&&r.synthetic.exact===r.synthetic.tested);
  return {group,key:w.key,pass,results};
}
