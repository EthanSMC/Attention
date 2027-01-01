// One explicitly invoked campaign. No clock, timer, background listener,
// quota override or automatic rollout. The operator provides the approved
// writer. Only broker.mjs in the existing writer can make a paid request.
import path from "node:path";
import fs from "node:fs";
import {digest} from "../contract.mjs";
import {traces} from "./cases.mjs";
import {kinds} from "./research.mjs";
import {counts,lessons,researchRequest} from "./request.mjs";
import {decode,replay,store} from "./replay.mjs";
import {priorLessons} from "./memory.mjs";

const phases=["draft","revise"];
export function prepare(dir,id,input,memory=[]) {
  if(!path.isAbsolute(dir)||!/^[a-f0-9]{16}$/u.test(id)||
     memory.some(m=>!lessons.includes(m))||new Set(memory).size!==memory.length)
    throw Error("invalid_study");
  const records=traces.parse(input);
  const partition=kind=>records.rows.filter(r=>r.partition===kind);
  for(const split of ["develop","check"])for(const site of ["wx","xhs"])
    if(!partition(split).some(r=>r.site===site))throw Error("missing_partition");
  fs.mkdirSync(dir,{mode:0o700,recursive:true});
  if(fs.realpathSync(dir)!==dir||(fs.statSync(dir).mode&0o077)!==0)throw Error("private_study_required");
  for(const g of kinds){
    const sub=path.join(dir,g);
    fs.mkdirSync(sub,{mode:0o700,recursive:true});
    if(fs.realpathSync(sub)!==sub||fs.statSync(sub).mode&0o077)throw Error("private_group_required");
  }
  const setup={experiment:id,origin:"shared_writer",approved:6,memory,groups:kinds,
    sha256:digest(JSON.stringify(records,null,2)),model:"deepseek-flash",
    develop:partition("develop").map(r=>r.key),check:partition("check").map(r=>r.key),
    automaticPromotion:false};
  store(path.join(dir,"observations.json"),records);
  store(path.join(dir,"protocol.json"),setup);
  return setup;
}
export async function dispatch(dir,group,phase,writer) {
  if(!kinds.includes(group)||!phases.includes(phase)||typeof writer!=="function")throw Error("unapproved_stage");
  const setup=decode(path.join(dir,"protocol.json"));
  const id=setup.experiment;
  if(setup.origin!=="shared_writer"||setup.approved!==6||setup.automaticPromotion!==false||
     !/^[a-f0-9]{16}$/u.test(id))throw Error("unapproved_study");
  const source=path.join(dir,"observations.json");
  const data=traces.parse(decode(source));
  if(digest(JSON.stringify(data,null,2))!==setup.sha256)throw Error("observation_drift");
  const folder=path.join(dir,group),key=group+"."+phase;
  const revision=phase==="revise";
  const previous=revision?decode(path.join(folder,"draft.json")):null;
  const acquisition={group,phase,memory:setup.memory,observed:counts(data.rows,group),
    feedback:revision?decode(path.join(folder,"feedback.json")):[]};
  const request=researchRequest(acquisition,previous);
  const target=path.join(folder,phase+".json"),marker=path.join(dir,key+".reserved");
  if(fs.existsSync(target)){
    const existing=decode(target);
    if(existing.requestHash!==request.requestHash||existing.hash!==digest(existing.raw)||
        decode(marker).requestHash!==existing.requestHash)throw Error("changed_reply");
    return "cached";
  }
  // Reserve before transport. A network or provider failure consumes the slot.
  // Even a simultaneous second harness cannot dispatch this request twice.
  const fd=fs.openSync(marker,"wx",0o600);
  try{
    fs.writeFileSync(fd,JSON.stringify({experiment:id,task:key,requestHash:request.requestHash,
      request:request.payload,at:new Date().toISOString()},null,2));
    fs.fsyncSync(fd);
  }finally{fs.closeSync(fd);}
  const result=await writer({id,acquisition});
  if(result.phase!==phase||result.group!==group||result.requestHash!==request.requestHash||
     result.hash!==digest(result.raw)||result.memoryHash!==request.memoryHash||result.observed!==request.observed||
     !/^(deepseek-flash|deepseek-v4\.1-flash(?:-[0-9]{4,8})?)$/iu.test(result.model))
    throw Error("changed_reply");
  store(target,result);
  return "received";
}
export async function runCampaign({dir,id,observations,memory,historyRoot,writer}) {
  const existing=path.join(dir,"protocol.json");
  const initial=memory??(fs.existsSync(existing)?decode(existing).memory:priorLessons(historyRoot));
  prepare(dir,id,observations,initial);
  for(const g of kinds) {
    await dispatch(dir,g,"draft",writer);
    await replay(dir,"feedback",g);
    await dispatch(dir,g,"revise",writer);
  }
  await replay(dir,"freeze");
  if(!fs.existsSync(path.join(dir,"locked.json")))return {stage:"development_rejected",serving:false};
  await replay(dir,"check");
  const passed=kinds.every(g=>decode(path.join(dir,g,"check.json")).pass);
  return {stage:passed?"ready_for_review":"holdout_failed",serving:false};
}
