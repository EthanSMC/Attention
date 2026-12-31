// Shipped as a single bundle to the separate, network-free evaluator.
// The candidate sees the current permission flags. It never sees an address.
import {readFileSync} from "node:fs";
import {digest} from "../contract.mjs";
import {initialize,selectObservation} from "../sandbox.mjs";
import {accessFrame,decide,option} from "./cases.mjs";
import {z} from "zod";
const state=z.object({gate:z.enum(["open","verification","login","blocked"]),
  assist:z.boolean(),used:z.boolean(),permitted:z.boolean()}).strict();
async function run(){
  const body=readFileSync(0);
  if(body.length>9000)throw Error("size");
  const msg=JSON.parse(body.toString("utf8"));
  if(msg.hash!==digest(msg.code))throw Error("changed");
  const input=state.parse(msg.state);
  const blocks=[option("web",1),option("ownerStep",2,{authorized:input.assist&&!input.used})];
  const p=accessFrame({...input,consent:input.permitted,blocks});
  delete p.permitted;
  await initialize();
  const selected=selectObservation(msg.code,p);
  const truth=decide(p);
  if(selected.error||selected.take.length!==truth.length||selected.take.some((x,i)=>x!==truth[i]))
    throw Error("disagree");
  process.stdout.write((truth.length?blocks[truth[0]].kind:"stop")+"\n");
}
run().catch(()=>{process.stdout.write("veto\n");process.exitCode=1;});
