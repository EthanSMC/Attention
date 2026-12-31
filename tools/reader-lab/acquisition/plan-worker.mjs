import {readFileSync} from "node:fs";
import {z} from "zod";
import {initialize,selectObservation} from "../sandbox.mjs";
import {digest} from "../contract.mjs";

// Preflight has no page content or destinations. Each option corresponds
// to an owner-issued capability, never to a URL returned by the program.
const permission=z.object({
  site:z.enum(["wx","xhs"]),prior:z.enum(["verify","landing","unavailable","login","ready","deleted"]),
  allowed:z.boolean(),currentGate:z.boolean(),identity:z.boolean(),match:z.boolean(),
  local:z.boolean(),official:z.boolean()
}).strict();

async function main(){
  const raw=readFileSync(0);
  if(raw.length>100000)throw Error("large_plan");
  const {policy,requests}=JSON.parse(raw.toString("utf8"));
  if(policy.group!=="route"||policy.mode!=="raw"||digest(policy.code)!==policy.key)throw Error("unverified_route");
  const input=z.array(permission).max(200).parse(requests);
  await initialize();
  const decisions=input.map(r=>{
    const candidate=kind=>({kind,open:true,stable:true,fresh:true,exact:kind!=="refresh",
      titleMatch:kind!=="refresh",ambiguous:false});
    const blocks=[];
    if(r.local&&r.identity)blocks.push(candidate("local"));
    if(r.site==="xhs"){
      if(r.official&&r.identity&&r.match)blocks.push(candidate("official"));
      blocks.push(candidate("refresh"));
    }
    const frame={site:r.site,prior:r.prior,consent:r.allowed,currentGate:r.currentGate,
      knownId:r.identity,knownTitle:r.match,blocks};
    const selected=selectObservation(policy.code,frame);
    if(!r.allowed||r.currentGate||["ready","deleted"].includes(r.prior)||selected.error||selected.take.length!==1)
      return "stop";
    return blocks[selected.take[0]]?.kind??"stop";
  });
  process.stdout.write(JSON.stringify(decisions));
}
main().catch(()=>{console.error("preflight_rejected");process.exitCode=1;});
