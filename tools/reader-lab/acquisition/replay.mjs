// Offline entry point only. The host verifies receipts and dispatches to
// a disposable, isolated worker. There is no model client in this program.
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {spawnSync} from "node:child_process";
import {build} from "esbuild";
import {digest} from "../contract.mjs";
import {traces} from "./cases.mjs";
import {kinds,prompt} from "./research.mjs";
import {counts,researchRequest} from "./request.mjs";

const here=path.dirname(fileURLToPath(import.meta.url));
export function read(file,limit=500000) {
  const s=fs.lstatSync(file);
  if(!s.isFile() || s.size>limit)throw Error("unexpected_file");
  return fs.readFileSync(file,"utf8");
}
export const decode=file=>JSON.parse(read(file));
export function store(file,x) {
  const content=JSON.stringify(x,null,2);
  if(fs.existsSync(file)) {
    if(read(file)!==content)throw Error("nondeterministic_replay");
    return;
  }
  fs.writeFileSync(file,content,{mode:0o600,flag:"wx"});
}
export async function workerBundle(entry="offline") {
  if(!["offline","audit-worker","plan-worker"].includes(entry))throw Error("unknown_worker");
  const bundle=await build({absWorkingDir:path.join(here,".."),entryPoints:[path.join(here,entry+".mjs")],bundle:true,write:false,
    platform:"node",format:"cjs",target:"node24",legalComments:"inline"});
  const bytes=bundle.outputFiles[0].contents;
  if(Buffer.from(bytes).includes("api.deepseek.com"))throw Error("broker_in_worker");
  const dir=path.join(here,"../dist");
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const file=path.join(dir,"acquisition-"+digest(bytes)+".cjs");
  if(!fs.existsSync(file)){
    fs.writeFileSync(file,bytes,{mode:0o444,flag:"wx"});
    fs.chmodSync(file,0o444);
  }
  if(!fs.lstatSync(file).isFile()||digest(fs.readFileSync(file))!==digest(bytes))throw Error("bundle_changed");
  return file;
}
export function isolation(file,packet) {
  if(!/^acquisition-[a-f0-9]{64}\.cjs$/u.test(path.basename(file))||
    path.dirname(file)!==path.resolve(here,"../dist")||
    digest(fs.readFileSync(file))!==path.basename(file).slice(12,-4))throw Error("worker_digest");
  const cmd=["run","--rm","-i","--pull","never","--network","none","--read-only","--pids-limit=48",
    "--security-opt","no-new-privileges:true","--cap-drop","ALL","--cpus","0.6","--memory","320m",
    "--memory-swap","320m","--tmpfs","/tmp:rw,noexec,nosuid,nodev,size=4m","--user","1000:1000",
    "--volume",file+":/opt/worker.cjs:ro","node:24.11.1-bookworm-slim",
    "node","--max-old-space-size=192","/opt/worker.cjs"];
  const outcome=spawnSync("docker",cmd,{input:JSON.stringify(packet),encoding:"utf8",
    timeout:480000,maxBuffer:1000000,windowsHide:true});
  if (outcome.status!==0)throw Error("worker_failed_"+(outcome.status??"timeout"));
  return JSON.parse(outcome.stdout);
}

export function receipt(dir,group,phase) {
  const r=decode(path.join(dir,group,phase+".json"));
  const s=decode(path.join(dir,group+"."+phase+".reserved"));
  const payload=s.request;
  if(r.group!==group||r.phase!==phase||r.hash!==digest(r.raw)||r.requestHash!==s.requestHash||
      s.requestHash!==digest(JSON.stringify(payload))||payload.model!=="deepseek-flash"||
      !/^(deepseek-flash|deepseek-v4\.1-flash(?:-[0-9]{4,8})?)$/iu.test(r.model))
    throw Error("bad_receipt");
  return r;
}

export async function replay(dir,stage,pick) {
  if(!dir||!path.isAbsolute(dir)||fs.realpathSync(dir)!==dir||fs.statSync(dir).mode&0o077||
      !["feedback","freeze","check"].includes(stage)||pick&&!kinds.includes(pick))throw Error("arguments");
  const study=decode(path.join(dir,"protocol.json"));
  const raw=read(path.join(dir,"observations.json"));
  if(study.sha256!==digest(raw))throw Error("input_changed");
  const input=traces.parse(JSON.parse(raw));
  for(const [key,partition] of [["develop","develop"],["check","check"]]){
    if(JSON.stringify(study[key])!==JSON.stringify(input.rows.filter(r=>r.partition===partition).map(r=>r.key)))
      throw Error("split_changed");
  }
  if(stage!=="check")input.rows=input.rows.filter(r=>r.partition==="develop");
  const worker=await workerBundle();
  const bundle=digest(fs.readFileSync(worker));
  if(stage==="check") {
    const locked=decode(path.join(dir,"locked.json"));
    for(const g of kinds) {
      const frozen=decode(path.join(dir,g,"freeze.json"));
      if(locked.input!==study.sha256||locked.worker!==bundle||locked[g]!==digest(JSON.stringify(frozen))||!frozen.accepted)
        throw Error("not_frozen");
    }
  }
  for(const group of pick?[pick]:kinds) {
    const subdir=path.join(dir,group);
    if(fs.realpathSync(subdir)!==subdir)throw Error("group_path");
    const receipts=[receipt(dir,group,"draft")];
    const observed=counts(input.rows,group);
    if(study.memory){
      const first=researchRequest({group,observed,phase:"draft",feedback:[],memory:study.memory});
      if(first.requestHash!==receipts[0].requestHash)throw Error("unbound_draft");
    }
    if(stage!=="feedback"){
      const next=receipt(dir,group,"revise");
      const feedback=decode(path.join(subdir,"feedback.json"));
      const messages=study.memory?researchRequest({group,phase:"revise",observed,memory:study.memory,feedback},receipts[0]).payload.messages:
        prompt(group,"revise",observed,receipts[0],feedback);
      if(digest(JSON.stringify(messages))!==digest(JSON.stringify(decode(path.join(dir,group+".revise.reserved")).request.messages)))
        throw Error("unbound_feedback");
      receipts.push(next);
    }
    const frozen=stage==="check"?decode(path.join(subdir,"freeze.json")):undefined;
    const value=isolation(worker,{stage,group,input,receipts,frozen});
    store(path.join(subdir,stage+".json"),value);
    if(stage==="feedback") {
      for(const r of value)console.log(group,r.index,...[r.real,r.synthetic].map(s=>
        [s.exact,s.tested,s.unsafe,s.errors,s.partial,s.missing].join("/")));
    }else if(stage==="freeze")console.log(group,value.accepted,value.trials.length,
      value.trials.slice(0,3).map(t=>[t.phase,t.index,t.variant,t.real.exact,t.synthetic.exact,t.synthetic.tested]));
    else console.log(group,value.pass,value.results.check.real.exact,value.results.check.synthetic.exact);
  }
  if(stage==="freeze"&&!pick){
    const lock={input:study.sha256,worker:bundle};
    for(const g of kinds){
      const result=decode(path.join(dir,g,"freeze.json"));
      if(!result.accepted)return;
      lock[g]=digest(JSON.stringify(result));
    }
    store(path.join(dir,"locked.json"),lock);
  }
}
if(process.argv[1]===fileURLToPath(import.meta.url))replay(...process.argv.slice(2)).catch(e=>{
  console.error(/^[a-z_0-9]{3,45}$/u.test(e.message)?e.message:"invalid_study");process.exitCode=1;
});
