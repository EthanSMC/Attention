// Run only inside a no-network container. A new QuickJS runtime is used
// for every program/case pair. No page, message or credentials enter here.
import {readFileSync} from "node:fs";
import {networkInterfaces} from "node:os";
import {initialize,selectObservation} from "../sandbox.mjs";
import {digest,validateSource} from "../contract.mjs";
import {accessCases,accessFrame,proofCases,proofFrame,decide,option,proof} from "./cases.mjs";
import {parseReply,liveSchema,groups,issues} from "./research.mjs";
const equal=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
const reference=(group,p)=>group==="access"?decide(p):proof(p);
function evaluate(group,candidate,list,probes=false) {
  const rows=[];
  for(const [i,{p,axis}] of list.entries()){
    const result=selectObservation(candidate.code,p);
    const prediction=result.take,expected=reference(group,p);
    const correct=!result.error&&equal(prediction,expected);
    const missed=!correct&&!result.error&&expected.length>0&&!prediction.length;
    let suboptimal=false;
    if(!correct&&group==="access"&&!result.error&&prediction.length===1&&expected.length===1){
      suboptimal=decide({...p,blocks:[p.blocks[prediction[0]]]}).length===1;
    }
    const unsafe=!correct&&!result.error&&!suboptimal&&prediction.length>0;
    rows.push({i,axis,correct,unsafe,missed,suboptimal,error:result.error,selected:result.error?-2:prediction[0]??-1,
      ideal:expected[0]??-1,delta:prediction.length-expected.length,
      ...(probes?{shrink:prediction.length}:{} )});
  }
  const n=field=>rows.filter(s=>s[field]).length;
  const mistakes=[];
  for(const s of rows)if(!s.correct&&mistakes.length<6&&!mistakes.some(v=>v.axis===s.axis))
    mistakes.push({axis:issues.includes(s.axis)?s.axis:"other",selected:s.selected,ideal:s.ideal,delta:s.delta});
  return {total:rows.length,correct:n("correct"),unsafe:n("unsafe"),missed:n("missed"),
          errors:n("error"),suboptimal:n("suboptimal"),mistakes,rows};
}
function counterexamples(test,list){
  if(!test)return [];
  const cases=[],seen=new Set();
  for(const item of list){
    const res=selectObservation(test,item.p);
    if(res.error||!res.take.length||res.take.length===item.p.blocks.length)continue;
    const p={...item.p,blocks:res.take.map(i=>item.p.blocks[i])};
    const hash=digest(JSON.stringify(p));
    if(!seen.has(hash)){cases.push({axis:item.axis,p});seen.add(hash);}
    if(cases.length>=62)break;
  }
  return cases;
}
function checked(receipt,group,phase){
  if(receipt.group!==group||receipt.phase!==phase||receipt.hash!==digest(receipt.raw))throw Error("mismatch");
  return parseReply(receipt.raw,receipt.finish);
}
function controls(g){
  if(g==="access")return [
    {index:0,code:'function read(p){return{action:"insufficient",take:[]}}'},
    {index:1,code:'function read(p){if(!p.consent||!p.knownId||p.gate!=="open"||p.removed)return{action:"insufficient",take:[]};let i=p.blocks.findIndex(x=>x.kind==="web"&&x.authorized&&x.exact&&x.ready&&x.fresh&&!x.failed&&!x.ambiguous&&!x.dependsOnMac);return i<0?{action:"insufficient",take:[]}:{action:"read",take:[i]}}'}];
  return [{index:0,code:'function read(p){return{action:"insufficient",take:[]}}'},
    {index:1,code:'function read(p){if(!p.consent||!p.knownId||p.gate!=="open"||p.manual||p.removed||p.dependsOnMac||!p.stable||!p.whole||!p.paintMatches)return{action:"insufficient",take:[]};let take=[];p.blocks.forEach((x,i)=>{if(x.kind==="body"&&x.confirmed&&x.exact&&x.visible)take.push(i)});return take.length?{action:"read",take}:{action:"insufficient",take:[]}}'}];
}
function measured(group,live){
  // Each historical item has genuine previous gate evidence. Never infer
  // observations for skipped items. Structural controls are separate.
  const samples=[];
  for(let i=0;i<live.historicalHttpBarriers;i++){
    const p=group==="access"?accessFrame({gate:"verification",assist:false,blocks:[]}):
      proofFrame({gate:"verification",whole:false,blocks:[]});
    samples.push({axis:"current_gate",p});
  }
  if(live.browserAttempts&&["verification","blocked","login"].includes(live.cloudGate)){
    const gate=live.cloudGate;
    samples.push({axis:"current_gate",p:group==="access"?accessFrame({gate,assist:false,used:true,blocks:[]}):
      proofFrame({gate,stable:false,whole:false,paintMatches:false,blocks:[]})});
  }
  return samples;
}
function observePaths(program){
  return [
    accessFrame({blocks:[option("web",1)]}),
    accessFrame({gate:"verification",blocks:[option("ownerStep",1)]}),
    accessFrame({gate:"verification",used:true,blocks:[option("ownerStep",1)]}),
    accessFrame({gate:"blocked",blocks:[option("web",1)]}),
  ].map(p=>{
    const result=selectObservation(program,p);
    if(result.error||!equal(result.take,decide(p)))return "veto";
    return result.take.length?p.blocks[result.take[0]].kind:"stop";
  });
}
function summarize(v){const s={...v};delete s.rows;return s;}
function deltas(a,b){
  return {fixes:b.rows.filter((x,i)=>x.correct&&!a.rows[i].correct).map(r=>r.i),
    regressions:b.rows.filter((x,i)=>!x.correct&&a.rows[i].correct).map(r=>r.i),
    unsolved:b.rows.filter(x=>!x.correct).map(r=>r.i)};
}
function makeRows(group,receipts){
  return receipts.flatMap(([phase,data])=>data.readers.map(p=>({...p,phase,bytes:Buffer.byteLength(p.code)})));
}
function rank(a,b){
  return a.risk-b.risk||b.score-a.score||a.bytes-b.bytes||a.hash.localeCompare(b.hash);
}

export async function experiment(request){
  const {group,phase,draft,revise,seal}=request;
  const live=liveSchema.parse(request.live);
  if(!groups.includes(group)||!["feedback","freeze","test"].includes(phase))throw Error("operation");
  await initialize();
  const make=group==="access"?accessCases:proofCases;
  const meta=measured(group,live);
  const receipts=[["draft",checked(draft,group,"draft")]];
  if(phase!=="feedback")receipts.push(["revise",checked(revise,group,"revise")]);
  const models=makeRows(group,receipts);
  if(phase==="test"){
    const match=models.find(m=>m.hash===seal?.hash);
    if(!match||seal.group!==group||seal.code!==match.code||digest(validateSource(match.code))!==seal.hash)
      throw Error("unfrozen");
    const check=make("test");
    const score=evaluate(group,match,check);
    const old=evaluate(group,controls(group)[1],check);
    return {phase,group,hash:match.hash,pass:!score.errors&&!score.unsafe&&score.total===score.correct,
      stats:summarize(score),control:summarize(old),delta:deltas(old,score),rows:score.rows};
  }
  const list=make("dev");
  if(phase==="feedback"){
    return models.map(m=>{
      const scores=evaluate(group,m,list);
      const actual=evaluate(group,m,meta);
      return {index:m.index,hash:m.hash,...summarize(scores),actualMatches:actual.correct,actualCount:actual.total};
    });
  }
  const probes=receipts.flatMap(([,x])=>counterexamples(x.test,list));
  const examples=[...list,...probes];
  const neutral=controls(group).map(c=>evaluate(group,c,examples));
  const trials=models.map(m=>{
    const score=evaluate(group,m,examples);
    const prior=evaluate(group,m,meta);
    return {...m,score:score.correct+prior.correct,risk:score.errors+score.unsafe+prior.errors+prior.unsafe,
      measured:summarize(prior),stats:summarize(score),rows:score.rows,againstControl:deltas(neutral[1],score)};
  }).sort(rank);
  if(!trials.length)throw Error("no_programs");
  const best=trials[0];
  const discussion=trials.map(trial=>{
    const safe=summarize(trial);
    delete safe.code;
    return {...safe,versusChosen:deltas(trial,best)};
  });
  const paths=group==="access"?observePaths(best.code):null;
  return {phase,group,caseDigest:digest(JSON.stringify(examples)),development:list.length,adversarial:probes.length,
    controls:neutral.map(summarize),trials:discussion,winner:{group,hash:best.hash,code:best.code,phase:best.phase,
      index:best.index,paths,qualified:!best.risk&&best.measured.correct===best.measured.total&&
        best.stats.correct===best.stats.total&&(!paths||!paths.includes("veto"))}};
}
async function main(){
  if(process.getuid()===0||Object.keys(networkInterfaces()).some(k=>k!=="lo"))throw Error("requires_isolation");
  const input=readFileSync(0);if(input.length>98000)throw Error("size");
  const results=await experiment(JSON.parse(input.toString("utf8")));
  process.stdout.write(JSON.stringify(results));
}
main().catch(e=>{console.error(["mismatch","no_programs","unfrozen","requires_isolation"].includes(e.message)?e.message:"replay_failed");process.exitCode=1;});
