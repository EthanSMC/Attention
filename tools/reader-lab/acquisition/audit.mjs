import fs from "node:fs";
import path from "node:path";
import {randomBytes} from "node:crypto";
import {fileURLToPath} from "node:url";
import {digest,prune} from "../contract.mjs";
import {kinds,parseCandidates} from "./research.mjs";
import {traces} from "./cases.mjs";
import {read,store,decode,isolation,receipt,workerBundle} from "./replay.mjs";

export function loadStudy(dir) {
  if(!path.isAbsolute(dir)||fs.realpathSync(dir)!==dir||fs.statSync(dir).mode&0o077)throw Error("private_study_required");
  const lock=decode(path.join(dir,"locked.json"));
  const raw=read(path.join(dir,"observations.json"));
  const study=decode(path.join(dir,"protocol.json"));
  if(digest(raw)!==lock.input||study.sha256!==lock.input)throw Error("bad_snapshot");
  const baseline={},candidates={};
  for(const group of kinds) {
    const sealed=decode(path.join(dir,group,"freeze.json"));
    const checked=decode(path.join(dir,group,"check.json"));
    if(digest(JSON.stringify(sealed))!==lock[group]||!sealed.accepted||checked.key!==sealed.winner.key)
      throw Error("bad_seal");
    const {phase,index,key,source,mode,variant,code}=sealed.winner;
    const rec=receipt(dir,group,phase);
    const r=parseCandidates(rec.raw,phase,rec.finish).readers.find(p=>p.index===index&&p.key===source);
    if(!r||key!==digest(code)||code!==[r.code,...prune(r.code)][variant])throw Error("unknown_candidate");
    baseline[group]={group,key,source,mode,code,phase,index};
    // This is a follow-up experiment after the first held-out test exposed
    // ambiguous notes. Never overwrite or relabel that test as unseen.
    candidates[group]={...baseline[group],mode:group==="route"?"raw":"combined"};
  }
  return {lock,baseline,candidates,observations:traces.parse(JSON.parse(raw))};
}
export function stress(seed) {
  let s=seed;
  const rand=limit=>{s=(Math.imul(1664525,s)+1013904223)>>>0;return Math.floor((s/4294967296)*limit);};
  const rows={route:[],wx:[],xhs:[]};
  const opt=(kind,attrs={})=>({kind,fresh:true,exact:kind!=="refresh",open:true,stable:true,ambiguous:false,
    titleMatch:kind!=="refresh",...attrs});
  for(let i=0;i<96;i++){
    const key="future-"+i;
    const n=i%8;
    const wx=i%3===0;
    const direct=opt("local"),lookup=opt("official"),missing=opt("refresh");
    const blocks=[direct,lookup,missing];
    if(n===0)direct.stable=false;
    if(n===1){direct.ambiguous=true;lookup.titleMatch=false;}
    if(n===2)direct.fresh=false;
    if(n===3)direct.exact=false;
    if(n===7){direct.open=false;lookup.open=false;}
    for(let j=2;j>0;j--){const v=rand(j+1);[blocks[j],blocks[v]]=[blocks[v],blocks[j]];}
    const frame={site:wx?"wx":"xhs",prior:["none","verify","login","unavailable"][rand(4)],
      consent:n!==5,currentGate:n===6,knownId:true,knownTitle:true,blocks};
    const pick=n===5||n===6?null:n===4?direct:wx?null:n===1||n===7?missing:lookup;
    rows.route.push({frame,key,axis:"identity",want:pick?[blocks.indexOf(pick)]:[]});
    for(const site of ["wx","xhs"]){
      const mp=site==="wx",root=mp?["content","article"][rand(2)]:["description","author"][rand(2)];
      const tag=(kind,n,group=1,copy=0)=>({root,kind,n,group,copy});
      const blocks=[{...tag("line",rand(300)+60,0),root:"card"},tag("title",15)];
      let want=[];
      const count=2+rand(15);
      if(n===1&&mp){want.push(blocks.length);blocks.push(tag("heading",3));}
      for(let j=0;j<count;j++){
        if(j===1)blocks.push(tag(mp?"counter":"topic",4+rand(18)));
        if(j===2)blocks.push(tag(mp?"byline":"media",1));
        const kind=j===0?"line":mp?["line","inline","code"][rand(3)]:["line","inline","wrap"][rand(3)];
        const size=j===0?100+rand(1000):rand(40)+1;
        want.push(blocks.length);blocks.push(tag(kind,size));
      }
      const axis=["ambiguity","inline","duplicate","gated","metadata","long","media","identity"][n];
      if(n===0){blocks.push(tag("line",1+rand(16),2));want=[];}
      if(n===2)blocks.push(tag("line",1300,8,1));
      if(n===4){blocks.splice(2,blocks.length-2,tag(mp?"heading":"topic",15),tag("time",8));want=[];}
      if(n===3||n===7)want=[];
      if(n===6)blocks.push(tag("media",17),tag("time",3));
      blocks.push({...tag("comment",rand(1000)+100),root:"page"});
      rows[site].push({key,axis,frame:{site,verified:n!==7,stable:true,open:n!==3,finished:true,blocks},want});
    }
  }
  return rows;
}
function gate(group,r) {
  const scores=[r.replay.after,r.stress.after,r.newCases.stats];
  if(group!=="route")scores.push(r.singleRoot.after);
  return scores.every(s=>s.exact===s.total&&s.error===0&&s.unsafe===0&&!s.veto);
}

export async function audit(dir) {
  const {lock,baseline,candidates,observations}=loadStudy(dir);
  const worker=await workerBundle("audit-worker");
  const results=path.join(dir,"followup");
  fs.mkdirSync(results,{recursive:true,mode:0o700});
  const sealed={prior:digest(JSON.stringify(lock)),worker:digest(fs.readFileSync(worker)),
    readers:digest(JSON.stringify(candidates)),origin:"followup_after_holdout",automaticPromotion:false};
  store(path.join(results,"lock.json"),sealed);
  const source=path.join(results,"seed.json");
  if(!fs.existsSync(source))store(source,{seed:randomBytes(4).readUInt32BE(0)});
  const blind=stress(decode(source).seed);
  const records=isolation(worker,{command:"audit",baseline,candidates,observations,blind});
  const approvals=Object.fromEntries(kinds.map(g=>[g,gate(g,records[g])]));
  store(path.join(results,"audit.json"),{sealed,approvals,records});
  for(const group of kinds){
    const r=records[group];
    console.log(group,approvals[group],...[r.replay.after,r.stress.after,r.singleRoot?.after,r.newCases.stats]
      .filter(Boolean).map(q=>[q.exact,q.total,q.unsafe,q.missed,q.error,q.veto].join("/")));
  }
}
export async function selectedReader(dir) {
  const {candidates,lock}=loadStudy(dir);
  const worker=await workerBundle("audit-worker");
  const report=decode(path.join(dir,"followup/audit.json"));
  if(report.sealed.worker!==digest(fs.readFileSync(worker))||report.sealed.prior!==digest(JSON.stringify(lock))||
     report.sealed.readers!==digest(JSON.stringify(candidates))||
     !kinds.every(g=>gate(g,report.records[g])))throw Error("review_required");
  const planner=await workerBundle("plan-worker");
  const select=records=>isolation(worker,{command:"apply",candidates,observations:traces.parse(records)});
  select.plan=requests=>isolation(planner,{policy:candidates.route,requests});
  return select;
}
if(process.argv[1]===fileURLToPath(import.meta.url))audit(process.argv[2]).catch(e=>{
  console.error(/^[a-z_0-9]{3,50}$/u.test(e.message)?e.message:"audit_rejected");process.exitCode=1;
});
