import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync,rmSync,existsSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {send} from "./broker.mjs";
import {compileRequest,parseReply} from "./research.mjs";
import {accessFrame,option,decide,proof,proofFrame,segment} from "./cases.mjs";

const live={historicalHttpBarriers:5,historicalBrowserBarriers:1,macLocalControl:5,officialIssuerPermission:false,
  standaloneUserStep:true,manual:"offered",cloudGate:"verification",browserAttempts:1,manualBodies:0,
  unattendedBodies:0,unattempted:4,independentSources:0};
const code='function read(p){return {action:"insufficient",take:[]}}';
const reply=JSON.stringify({ideas:[],readers:[{name:"stub",code,probe:"consent"}],test:code});
const success=()=>Promise.resolve(new Response(JSON.stringify({model:"deepseek-flash",usage:{prompt_tokens:2,completion_tokens:3},
  choices:[{message:{content:reply},finish_reason:"stop"}]}),{status:200}));
function fixture(){
  const dir=mkdtempSync(join(tmpdir(),"wx-offline-check-"));
  for(const [k,v] of Object.entries({"allowance":{finite:true,calls:1,fixture:true,slots:["access.draft"],until:Date.now()+60000},
    "access.draft.observed":live}))
    writeFileSync(join(dir,k+".json"),JSON.stringify(v),{mode:0o600});
  return dir;
}
test("reject extra fields, private values, wrong phases and impossible counts before paying",()=>{
  const p=compileRequest("access","draft",live);
  assert.ok(!/https?:|\/Users\/|__biz|人工/u.test(JSON.stringify(p.payload)));
  for(const data of [{...live,raw:"message"},{...live,cloudGate:"secret"},{...live,manualBodies:2},
    {...live,browserAttempts:5},{...live,macLocalControl:"5"}])
    assert.throws(()=>compileRequest("access","draft",data));
  assert.throws(()=>compileRequest("proof","revise",live,{group:"access",phase:"draft",raw:reply}));
});
test("keep only complete programs when an optional trailing test was truncated",()=>{
  const cut=reply.slice(0,reply.indexOf(',"test":'))+',"test":"function read(p){return';
  assert.equal(parseReply(cut,"stop").readers.length,0);
  assert.equal(parseReply(cut,"length").readers.length,1);
  assert.equal(parseReply(cut,"length").test,null);
  assert.equal(parseReply(reply.slice(0,90),"length").readers.length,0);
  assert.equal(parseReply(reply.replaceAll("function read","function bad")).readers.length,0);
});
test("a duplicate receipt replays, disallowed slots are rejected and interruption consumes one reservation",async()=>{
  for(const fail of [false,true]){
    const dir=fixture();
    try{
      let count=0;
      const stub=async()=>{count++;if(fail)throw Error("interrupted");return success();};
      if(fail){
        await assert.rejects(send(dir,"access","draft",stub),/interrupted/);
        await assert.rejects(send(dir,"access","draft",stub),/spent/);
      }else{
        const original=await send(dir,"access","draft",stub);
        assert.deepEqual(original,await send(dir,"access","draft",stub));
      }
      assert.equal(count,1);
      assert.ok(existsSync(join(dir,"access.draft.reserved")));
      await assert.rejects(send(dir,"proof","draft",stub),/no_allowance/);
    }finally{rmSync(dir,{recursive:true,force:true});}
  }
});
test("operator consent is distinct from scope and does not follow a prior gate",()=>{
  const gate=accessFrame({gate:"verification"});
  assert.deepEqual(decide(gate),[2]);
  assert.deepEqual(decide({...gate,used:true}),[]);
  assert.deepEqual(decide({...gate,assist:false}),[]);
  assert.deepEqual(decide({...gate,blocks:[option("ownerStep",1,{authorized:false})]}),[]);
  assert.deepEqual(decide(accessFrame({prior:"verification"})),[0]);
  assert.deepEqual(decide(accessFrame({blocks:[option("local",1),option("web",2,{failed:true})]})),[]);
});
test("assisted and Mac bodies never get automatic credit even with complete text",()=>{
  assert.deepEqual(proof(proofFrame()),[1,3,4]);
  for(const override of [{dependsOnMac:true},{manual:true},{whole:false},{consent:false},{origin:"unknown"},
    {blocks:[segment("lead",0),segment("continuation",2)]},
    {blocks:[segment("lead",0),segment("continuation",1,{visible:false})]}])
    assert.deepEqual(proof(proofFrame(override)),[]);
});
