import {readFileSync} from "node:fs";
import {initialize,selectObservation} from "../sandbox.mjs";
import {traces,synthetic} from "./cases.mjs";
import {kinds} from "./research.mjs";
import {collectFeedback,freeze,check} from "./evaluate.mjs";

async function main() {
  const s=readFileSync(0);
  if(s.length>1000000)throw Error("packet_size");
  const {stage,group,input,receipts,frozen}=JSON.parse(s.toString("utf8"));
  const records=traces.parse(input);
  if(!kinds.includes(group)||!["feedback","freeze","check"].includes(stage)||
    (stage!=="check"&&records.rows.some(r=>r.partition!=="develop")))throw Error("invalid_stage");
  await initialize();
  // Compile the Wasm hot path on synthetic data before scoring. A cold JIT
  // on a throttled machine must not be confused with a program regression.
  const canary="function read(p){const a=[];for(const [i,b] of p.blocks.entries()) if(b.n>0 && b.root==='content')a.push(i);return a.length?{action:'read',take:a}:{action:'insufficient',take:[]}}";
  const source=synthetic("wx").find(r=>r.axis==="long").frame;
  const frame=source;
  for(let i=0;i<12;i++){
    const r=selectObservation(canary,frame);
    if(i>=9&&(r.error||r.take.length!==127))throw Error("slow_host");
  }
  const fn={feedback:collectFeedback,freeze,check}[stage];
  const output=fn(group,records,receipts,frozen);
  process.stdout.write(JSON.stringify(output));
}
main().catch(()=>{console.error("replay_rejected");process.exitCode=1;});
