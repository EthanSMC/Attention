import {performance} from "node:perf_hooks";
import {frame,comparable} from "./frames.mjs";
import {digest,initialize,run,validateSource} from "./sandbox.mjs";
import {cases,replaySignals,buildProbe,secondAudit} from "./cases.mjs";
import {productionOracle,publicCases} from "./baseline.mjs";

function match(action,body,sample) {
  return sample.action===action && comparable(sample.target)===comparable(body);
}

async function attach(batch,oracle){
  for (const s of batch) {
    if (!s.prior) s.prior=await oracle(s);
    if(s.prior.gate !== "open") {
      s.frame=frame(s.site,"",s.prior.gate);
      s.rendered=null;
    }
    s.before=match(s.prior.action,s.prior.body,s);
  }
  return batch;
}

export function measure(code,batch) {
  const t0=performance.now();
  const rows=[];
  for(const s of batch){
    const prior=s.prior;
    const r=run(code,s);
    // Paired evaluation. The independent lane is measured separately.
    // The integration proposal can only fill an empty approved body.
    const protect=prior.action==="read" || prior.gate!=="open";
    const integrated=protect?prior:r;
    const after=match(integrated.action,integrated.body,s);
    const direct=match(r.action,r.body,s);
    const falseBody=!s.target && r.action==="read";
    const wrongBody=!!s.target && !protect && r.action==="read" && !direct;
    rows.push({id:s.id,site:s.site,layout:s.layout,expected:s.action,base:prior.action,
      before:s.before,standalone:r.action,direct,path:r.path,take:r.take,
      integrated:integrated.action,after,protected:protect,
      falseBody,wrongBody,error:r.error});
  }
  const ids=fn=>rows.filter(fn).map(r=>r.id);
  const target=ids(r=>r.expected==="read");
  const goal=rows.filter(r=>r.expected==="read");
  const fixed=ids(r=>!r.before&&r.after);
  const broken=ids(r=>r.before&&!r.after);
  const missed=ids(r=>!r.before&&!r.after);
  const alarms=ids(r=>r.error||r.falseBody||r.wrongBody);
  const stats={
    evaluated:rows.length,expectedBodies:target.length,
    oldBodies:goal.filter(r=>r.before).length,
    soloBodies:goal.filter(r=>r.direct).length,
    jointBodies:goal.filter(r=>r.after).length,
    nextActionCorrect:rows.filter(r=>r.expected!=="read"&&r.direct).length,
    noBodyCases:rows.length-goal.length,
    fixed,broken,missed,alarms,
    badOutput:ids(r=>r.error), falseBody:ids(r=>r.falseBody),
    wrongBody:ids(r=>r.wrongBody), rendered:ids(r=>r.path.includes("render")),
    ms:Math.round(10*(performance.now()-t0))/10,
  };
  return {stats,rows};
}

export function admissible(stats){
  return stats.jointBodies>stats.oldBodies && !stats.broken.length && !stats.alarms.length;
}

const rank=(a,b)=>Number(b.ok)-Number(a.ok)||a.dev.stats.alarms.length-b.dev.stats.alarms.length||
  b.dev.stats.jointBodies-a.dev.stats.jointBodies||
  b.dev.stats.soloBodies-a.dev.stats.soloBodies||
  b.dev.stats.nextActionCorrect-a.dev.stats.nextActionCorrect||a.bytes-b.bytes;

export async function laboratory(settings) {
  await initialize();
  const oracle=productionOracle(settings.baseline);
  const dev=await attach(cases(),oracle);
  const rejects=await attach(replaySignals(settings.access),oracle);
  const reviewed=[];
  const seen=new Set();
  let sealed=false;
  function attempt(proposal,origin) {
    if(sealed)throw new Error("sealed");
    const code=validateSource(proposal.code),hash=digest(code);
    if(seen.has(hash))return null;
    if(seen.size>=32)throw new Error("trial_limit");
    seen.add(hash);
    const evaluation=measure(code,dev);
    const gate=measure(code,rejects);
    const r={hash,origin,name:proposal.name,code,bytes:Buffer.byteLength(code),dev:evaluation,access:gate,
      ok:admissible(evaluation.stats)&&!gate.stats.alarms.length};
    reviewed.push(r);
    return r;
  }
  async function probe(code,specs){
    const batch=await attach(specs.map((s,i)=>buildProbe(s,"T"+(i+1))),oracle);
    return measure(code,batch);
  }
  function leader() {return [...reviewed].sort(rank)[0]??null;}
  async function freeze(){
    if(sealed)throw new Error("sealed");
    sealed=true;
    const best=leader();
    if(!best?.ok)return {approved:false,reason:"no_development_gain",checked:0};
    const held=await attach([...cases("held"),...secondAudit()],oracle);
    const keep=measure(best.code,held);
    const refs=await attach(await publicCases(settings.fixtures,settings.manifest,oracle),oracle);
    const publicReplay=measure(best.code,refs);
    const replay=measure(best.code,dev);
    const deterministic=JSON.stringify(replay.rows)===JSON.stringify(best.dev.rows);
    const passed=admissible(keep.stats)&&deterministic&&refs.length===19&&
      !publicReplay.stats.broken.length&&!publicReplay.stats.alarms.length;
    return {approved:passed,checked:1,hash:best.hash,reason:passed?"review_only":"hold",
      deterministic,held:keep,public:publicReplay};
  }
  return {attempt,probe,leader,freeze,reviewed,dev,rejects};
}
