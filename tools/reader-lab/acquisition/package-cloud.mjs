// Build an export that cannot run the writer, contact any site, or carry
// private traces. The worker gets the approved candidates plus synthetic data.
import fs from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {digest} from "../contract.mjs";
import {loadStudy,stress} from "./audit.mjs";
import {decode,store,isolation,workerBundle} from "./replay.mjs";

const [dir,out]=process.argv.slice(2);
if(!dir||!out||!path.isAbsolute(out))throw Error("arguments");
const {baseline,candidates}=loadStudy(dir);
const local=decode(path.join(dir,"followup/audit.json"));
const worker=await workerBundle("audit-worker");
if(!["route","wx","xhs"].every(g=>local.approvals[g])||digest(fs.readFileSync(worker))!==local.sealed.worker||
    local.sealed.readers!==digest(JSON.stringify(candidates)))throw Error("unverified_run");
const build=(key,site,partition,lines)=>({key,site,partition,lines,server:site==="wx"?"verification_required":"source_not_found",
  matched:true,stable:true,channel:site==="wx"?"visible":"app_only",tags:site==="wx"?0:2});
const observations={version:1,content:"visible_structure_only",rows:[
  build("T01","wx","develop",[30,56,82]),build("T02","xhs","develop",[10,7]),
  build("T03","wx","check",[91,20,104,23]),build("T04","xhs","check",[]),
]};
const packet={command:"audit",baseline,candidates,observations,blind:stress(0x15c0ffee)};
const json=JSON.stringify(packet);
if(/https?:|\/Users\/|sk-[a-zA-Z0-9_-]{12,}|xsec_|cookie|authorization|[\u4e00-\u9fff]/iu.test(json))
  throw Error("private_or_external");
const a=isolation(worker,packet),b=isolation(worker,packet);
const proof=JSON.stringify(a);
if(proof!==JSON.stringify(b))throw Error("unstable");
let tested=0;
for(const group of ["route","wx","xhs"]){
  const stats=[a[group].stress.after,a[group].newCases.stats,a[group].singleRoot?.after].filter(Boolean);
  if(!stats.every(s=>s.exact===s.total&&!s.veto&&!s.error&&s.total>0))throw Error("bad_synthetic_outcome");
  tested+=stats.reduce((n,s)=>n+s.total,0);
}
if(tested!==664)throw Error("matrix_changed");
fs.mkdirSync(out,{mode:0o700,recursive:true});
if(fs.realpathSync(out)!==out||fs.statSync(out).mode&0o077)throw Error("private_export_required");
const assets=path.join(out,"assets");
fs.mkdirSync(assets,{mode:0o700,recursive:true});
const bundle=fs.readFileSync(worker);
if(/api\.deepseek\.com|DEEPSEEK_API_KEY|\/run\/secrets|node:sqlite/u.test(bundle.toString()))
  throw Error("forbidden_worker_dependency");
for(const [name,value] of [["worker.cjs",bundle],["matrix.json",json]]){
  const target=path.join(assets,name);
  if(fs.existsSync(target)){
    if(digest(fs.readFileSync(target))!==digest(value))throw Error("changed_export");
  }else fs.writeFileSync(target,value,{flag:"wx",mode:0o600});
}
const id=digest(bundle.toString()+json).slice(0,16);
const archive=path.join(out,id+".tar.gz");
if(!fs.existsSync(archive)){
  execFileSync("tar",["-czf",archive,"-C",assets,"worker.cjs","matrix.json"],
    {env:{...process.env,COPYFILE_DISABLE:"1"}});
}
fs.chmodSync(archive,0o600);
const manifest={id,tested,worker:digest(bundle),matrix:digest(json),expected:digest(proof),
  archive:digest(fs.readFileSync(archive)),liveCalls:0,realInputs:0,serving:false};
store(path.join(out,"manifest.json"),manifest);
console.log("offline synthetic comparison",id,tested,fs.statSync(archive).size);
