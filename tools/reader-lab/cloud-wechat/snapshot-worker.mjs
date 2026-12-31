// Offline-only structural regression with an independent public fixture oracle.
import {networkInterfaces} from "node:os";
import {readFileSync} from "node:fs";
import {z} from "zod";
import {digest,validateSource} from "../contract.mjs";
import {initialize,selectObservation} from "../sandbox.mjs";
import {proofFrame,proof,segment} from "./cases.mjs";
const boolean=z.boolean();
const item=z.object({key:z.string().regex(/^P[0-9]{2}$/u),expected:boolean,expectedUnits:z.number().int().nonnegative(),
  units:z.number().int().min(0).max(80000),stable:boolean,complete:boolean,agree:boolean,heading:boolean,
  paint:boolean,blocked:boolean,endToEndPrior:boolean,originLinks:z.number().int().min(0).max(100),
  blocks:z.array(z.number().int().positive().max(80000)).max(480)}).strict();
const same=(actual,want)=>actual.length===want.length&&actual.every((v,i)=>v===want[i]);
async function run(){
  if(process.getuid()===0||Object.keys(networkInterfaces()).some(k=>k!=="lo"))throw Error("isolation");
  const raw=readFileSync(0);if(raw.length>60000)throw Error("size");
  const {program,rows}=JSON.parse(raw.toString("utf8"));
  if(digest(validateSource(program.code))!==program.hash||program.group!=="proof"||!program.qualified)throw Error("scope");
  const docs=z.array(item).length(12).parse(rows);
  if(new Set(docs.map(x=>x.key)).size!==12)throw Error("duplicate");
  await initialize();
  const results=[];
  for(const doc of docs){
    const p=proofFrame({gate:doc.blocked?"blocked":"open",origin:"official",stable:doc.stable,whole:doc.complete,
      paintMatches:doc.paint,blocks:doc.blocks.map((units,i)=>segment("body",i,{units,confirmed:doc.agree}))});
    const result=selectObservation(program.code,p);
    const control=proof(p);
    const length=doc.blocks.reduce((sum,n)=>sum+n,0);
    const full=!result.error&&result.take.length>0&&result.take.length===doc.blocks.length&&same(control,result.take)&&
      length>0&&length===doc.units&&doc.agree&&doc.stable&&doc.complete&&doc.paint;
    const neutral=control.length>0&&control.length===doc.blocks.length&&length===doc.units;
    const matches=full&&doc.expected&&length===doc.expectedUnits;
    const mistake=full&&!matches;
    // Do not let a manual, incomplete or Mac-dependent diagnostic earn a body.
    for(const v of [{manual:true},{dependsOnMac:true},{gate:"verification"},{whole:false},{knownId:false}]){
      const r=selectObservation(program.code,{...p,...v});
      if(r.error||r.take.length>0)throw Error("false_accept");
    }
    results.push({key:doc.key,expected:doc.expected,prior:doc.endToEndPrior,neutral,verified:matches,
      dishonest:mistake,heading:doc.heading,chars:matches?length:0});
  }
  const count=fn=>results.filter(fn).length;
  process.stdout.write(JSON.stringify({tier:"offline_public_structure",network:false,program:program.hash,
    expected:count(x=>x.expected),prior:count(x=>x.prior),neutral:count(x=>x.neutral),verified:count(x=>x.verified),
    incorrect:count(x=>x.dishonest),negativeVariants:results.length*5,results})+"\n");
}
run().catch(()=>{console.error("snapshot_rejected");process.exitCode=1;});
