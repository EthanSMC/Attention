import fs from "node:fs";
import path from "node:path";
import {approaches} from "./approaches.mjs";
import {iterations} from "./iterations.mjs";
import {digest} from "./sandbox.mjs";
import {laboratory} from "./evaluate.mjs";
import {accessSchema,feedbackFor,parseReply,taskSchema} from "./protocol.mjs";
import {prune} from "./contract.mjs";
import {adapt,comparisons,neutral} from "./views.mjs";

const usage="node main.mjs prepare|reference|draft|revise|freeze|replay DIR [16 hex digit run ID]";
const read=(base,name)=>JSON.parse(fs.readFileSync(path.join(base,name+".json"),"utf8"));
const write=(base,name,data)=>{
  const dest=path.join(base,name+".json");
  const content=JSON.stringify(data,null,2)+"\n";
  if(fs.existsSync(dest)) {
    if(fs.readFileSync(dest,"utf8")===content)return;
    throw Error("refusing_to_overwrite_"+name);
  }
  fs.writeFileSync(dest,content,{flag:"wx",mode:0o600});
};
function measured(meta){
  const {stats}=meta;
  return {bodies:stats.jointBodies,solo:stats.soloBodies,base:stats.oldBodies,expected:stats.expectedBodies,
    alarms:stats.alarms.length,fixed:stats.fixed.length,broken:stats.broken.length,unresolved:stats.missed.length};
}
function receiptFor(packet) {
  if(packet.digest!==digest(packet.raw))throw Error("changed_reply");
  return {phase:packet.phase,model:packet.model,input:packet.input,output:packet.output,used:packet.used,
    finish:packet.finish,digest:packet.digest};
}
export function accessOnly(source) {
  const rows=source.rows;
  const wx=rows.filter(i=>i.source==="wechat_official_article"&&!i.reused);
  const xhs=rows.filter(i=>i.source==="xiaohongshu"&&!i.reused);
  return accessSchema.parse({
    wxVerify:wx.filter(r=>r.code==="verification_required").length,
    xhsLogin:xhs.filter(r=>r.code==="login_required").length,
    xhsUnavailable:xhs.filter(r=>r.code==="source_not_found").length,
  });
}
function input(stage,access,list=[],formatFailure=false){
  return taskSchema.parse({phase:stage,access,formatFailure,priorPatterns:[],feedback:list.slice(0,2).map(feedbackFor)});
}
function grid(all){
  return all.map(t=>({artifact:t.hash,source:t.origin,bytes:t.bytes,ok:t.ok,development:measured(t.dev),
    accessSignals:{body:t.access.stats.jointBodies,actions:t.access.stats.nextActionCorrect,
      cases:t.access.rows.length,errors:t.access.stats.alarms.length}}));
}

export async function start(args) {
  const [mode,directory,id]=args;
  if(!directory||!mode)throw Error(usage);
  const dir=path.resolve(directory);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  if(mode==="prepare"){
    const access=accessOnly(read(dir,"results"));
    write(dir,"signals",access);
    return access;
  }
  if(!id||!/^[a-f0-9]{16}$/u.test(id))throw Error(usage);
  const access=accessSchema.parse(read(dir,"signals"));
  if(mode==="draft"){
    write(dir,"draft-task",{id,input:input("draft",access)});
    return {phase:"draft",access};
  }
  const lab=await laboratory({
    baseline:path.join(dir,"index.cjs"),fixtures:path.join(dir,"public-html"),
    manifest:path.join(dir,"platform-cases.jsonl"),access,
  });
  if(mode==="replay") {
    const saved=read(dir,"frozen");
    for(const t of saved.trials) {
      const next=lab.attempt(t,t.origin);
      if(!next||next.hash!==t.hash)throw Error("changed_program");
      for(const part of ["dev","access"]){
        const ix=next[part].rows.findIndex((r,i)=>JSON.stringify(r)!==JSON.stringify(t[part].rows[i]));
        if(ix>=0||next[part].rows.length!==t[part].rows.length){
          console.error(JSON.stringify({program:next.hash.slice(0,12),part,index:ix,
            expected:t[part].rows[ix]?.error??null,received:next[part].rows[ix]?.error??null}));
          throw Error("non_reproducible");
        }
      }
      if(t.probe) {
        const test=await lab.probe(t.code,[t.probe]);
        next.ok=next.ok&&test.rows.every(r=>r.direct&&!r.error);
      }
      if(t.parent) {
        const parent=lab.reviewed.find(v=>v.hash===t.parent);
        if(!parent)throw Error("unknown_parent");
        next.ok=next.ok&&preserves(parent,next);
      }
    }
    if((lab.leader()?.hash??null)!==saved.winner)throw Error("selection_changed");
    const replay=await lab.freeze();
    const check=read(dir,"verdict");
    if(saved.mode==="freeze"){
      const revision=read(dir,"revise-task").input;
      if(revision.formatFailure||!revision.feedback.length)replay.approved=false;
    }
    if(replay.approved!==check.approved||JSON.stringify(replay.held?.rows)!==JSON.stringify(check.held?.rows)||
       JSON.stringify(replay.public?.rows)!==JSON.stringify(check.public?.rows))throw Error("replay_changed");
    return {reproducible:true,approved:replay.approved,serving:false,hash:replay.hash};
  }
  if(!["reference","revise","freeze"].includes(mode))throw Error(usage);
  if(fs.existsSync(path.join(dir,"frozen.json")))throw Error("already_frozen");
  const inputs=[],plans=[],invalid=[];
  if(mode==="reference"){
    for(const candidate of [...approaches,...iterations]){
      const track=approaches.includes(candidate)?"initial":"coding_agent";
      lab.attempt(candidate,track);
      const {name,difference,probe,reject}=candidate;
      plans.push({name,difference,probe,reject});
    }
  } else {
    for(const phase of (mode==="revise"?["draft"]:["draft","revise"])){
      const packet=read(dir,phase+"-reply");
      if(packet.phase!==phase||JSON.stringify(packet.access)!==JSON.stringify(access))throw Error("wrong_reply");
      inputs.push(receiptFor(packet));
      let parsed;
      try {parsed=parseReply(packet.raw,phase);}
      catch {invalid.push(phase);continue;}
      invalid.push(...parsed.rejected.map(i=>phase+"-"+i));
      plans.push(...parsed.approaches);
      for(const p of parsed.readers) {
        const trial=lab.attempt(p,phase);
        if(!trial)continue;
        trial.original=p.original;
        trial.changes=p.changes;
        trial.index=p.index;
        trial.probe=p.probe;
        trial.selfTest=await lab.probe(p.code,[p.probe]);
        trial.ok=trial.ok&&trial.selfTest.rows.every(r=>r.direct&&!r.error);
      }
    }
    if(mode==="revise"){
      const list=[lab.leader(),...lab.reviewed].filter((t,i,a)=>t&&a.indexOf(t)===i);
      write(dir,"revise-task",{id,input:input("revise",access,list,invalid.length>0)});
      return {phase:"revise",candidates:lab.reviewed.length,invalid};
    }
  }
  if(!lab.reviewed.length)throw Error("no_valid_programs");
  const originalCount=lab.reviewed.length;
  const rawEligible=lab.reviewed.filter(r=>r.ok).length;
  if(mode==="freeze"&&!rawEligible){
    const candidates=[...lab.reviewed,{code:neutral,name:"take-visible",hash:digest(neutral)}];
    // Do not train on holdout labels. Register the transform, parent,
    // full new code and all outcomes, including the no-model control.
    for (const c of candidates) for(const view of comparisons) {
      let program;
      try {program=adapt(c.code,view);} catch {continue;}
      const neutralControl=c.code===neutral;
      const t=lab.attempt({name:c.name+" / "+view.name,code:program},
        neutralControl?"control":"adapted");
      if(!t)continue;
      t.view=view.name;
      t.derivedFrom=c.hash;
      if(c.probe){
        t.probe=c.probe;
        t.selfTest=await lab.probe(t.code,[c.probe]);
        t.ok=t.ok&&t.selfTest.rows.every(r=>r.direct&&!r.error);
      }
    }
  }
  // Remove dispensable statements only after a viable program exists.
  // An equal aggregate score cannot conceal damage to a different page.
  if(mode==="freeze"&&lab.leader()?.ok) {
    const parent=lab.leader();
    for(const code of prune(parent.code)){
      if(lab.reviewed.length>=32)break;
      const smaller=lab.attempt({name:"prune",code},"simplified");
      if(!smaller)continue;
      smaller.parent=parent.hash;
      if(parent.probe) {
        smaller.probe=parent.probe;
        smaller.selfTest=await lab.probe(code,[parent.probe]);
        smaller.ok=smaller.ok&&smaller.selfTest.rows.every(r=>r.direct&&!r.error);
      }
      smaller.ok=smaller.ok&&preserves(parent,smaller);
    }
  }
  const winner=lab.leader();
  const frozen={id,access,mode,inputs,plans,invalid,trials:lab.reviewed,grid:grid(lab.reviewed),winner:winner?.hash??null};
  write(dir,"frozen",frozen);
  // The selected program and criteria are committed to the run directory
  // before any held examples are constructed or evaluated.
  const revision=mode==="freeze" ? read(dir,"revise-task").input:null;
  const verdict=await lab.freeze();
  if(revision?.formatFailure||revision&&revision.feedback.length===0) {
    verdict.approved=false;
    verdict.feedbackMissing=true;
    verdict.reason="hold";
  }
  write(dir,"verdict",verdict);
  const report={id,mode,receipts:inputs,plans:plans.length,candidates:lab.reviewed.length,invalid,
    originalCount,rawEligible,feedbackCount:revision?.feedback?.length??0,formatFailure:revision?.formatFailure??false,
    selectedOrigin:verdict.hash?winner.origin:null,
    chosen:verdict.hash??null,dev:winner?measured(winner.dev):null,
    public:verdict.public?measured(verdict.public):null,held:verdict.held?measured(verdict.held):null,
    actions:winner?.access.stats.nextActionCorrect,blocked:winner?.access.rows.length,
    recovered:winner?.access.stats.jointBodies,
    approvedForReview:verdict.approved,serving:false};
  write(dir,"summary",report);
  return report;
}

function preserves(prev,next) {
  return next.bytes<prev.bytes&&["dev","access"].every(k=>prev[k].rows.every((r,i)=>
    (!r.direct||next[k].rows[i].direct)&&(!r.after||next[k].rows[i].after)));
}

if(process.argv[1] && (process.argv[1].endsWith("/main.mjs")||process.argv[1].endsWith("/lab.cjs"))) {
  process.umask(0o077);
  start(process.argv.slice(2)).then(value=>console.log(JSON.stringify(value))).catch(e=>{
    const message=(typeof e?.message==="string" && /^[a-z_]{3,60}$/u.test(e.message))?e.message:"input_or_runtime_failure";
    console.error(message);
    process.exitCode=1;
  });
}
