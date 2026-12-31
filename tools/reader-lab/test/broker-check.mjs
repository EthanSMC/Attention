import fs from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {spawnSync} from "node:child_process";
import assert from "node:assert/strict";
assert.equal(process.env.OFFLINE_TEST,"1");
fs.writeFileSync("/run/secrets/attention_hl_deepseek","sk-fixture-"+"a".repeat(22),{flag:"wx"});
const db=new DatabaseSync("/var/lib/attention-writer/budget.sqlite");
db.exec("CREATE TABLE sent(at INTEGER NOT NULL)");
for(let i=0;i<4;i++)db.prepare("INSERT INTO sent VALUES (?)").run(Date.now());
const used=()=>db.prepare("SELECT count(*) AS n FROM sent").get().n;
const call=packet=>spawnSync(process.execPath,["--require","/test/mock-transport.cjs","--input-type=commonjs","-"],{
 input:fs.readFileSync("/src/broker.cjs"),env:{ATTENTION_LAB_PACKET:Buffer.from(JSON.stringify(packet)).toString("base64")},timeout:20000,
});
const id="1234567812345678",input={phase:"draft",feedback:[],access:{wxVerify:5,xhsLogin:1,xhsUnavailable:5},formatFailure:false,priorPatterns:[]};
const score={tested:1,exact:0,missing:1,partial:0,unsafe:0,errors:0,examples:[]};
for(const [i,group] of ["route","wx","xhs"].entries()){
  const observed={site:group,wxBlocked:3,wxVisible:3,oldLanding:1,oldApp:3,exactNote:3,caption:1,mediaOnly:2};
  const acquisition={group,phase:"draft",observed,memory:["mixed_sources"],feedback:[]};
  if(!i){
    assert.notEqual(call({id,acquisition:{...acquisition,memory:["private raw text"]}}).status,0);
    assert.notEqual(call({id,acquisition:{...acquisition,observed:{...observed,url:"https://example.org/"}}}).status,0);
    assert.equal(used(),4);
  }
  const draft=call({id,acquisition});
  assert.equal(draft.status,0);
  assert.equal(JSON.parse(draft.stdout).group,group);
  assert.deepEqual(draft.stdout,call({id,acquisition}).stdout);
  assert.notEqual(call({id,acquisition:{...acquisition,memory:[]}}).status,0);
  const next={...acquisition,phase:"revise",feedback:[{index:0,real:score,synthetic:score,probe:score}]};
  assert.notEqual(call({id,acquisition:{...next,feedback:[]}}).status,0);
  assert.equal(used(),5+2*i);
  assert.equal(call({id,acquisition:next}).status,0);
  assert.equal(used(),6+2*i);
}
assert(call({id,input:{...input,url:"https://example.org/"}}).status!==0);
assert.equal(used(),10);
const first=call({id,input});
assert.equal(first.status,0);
assert.equal(JSON.parse(first.stdout).used,11);
assert.deepEqual(first.stdout,call({id,input}).stdout);
assert.equal(used(),11);
assert(call({id,input:{...input,phase:"revise",access:{...input.access,xhsLogin:3}}}).status!==0);
const revised=call({id,input:{...input,phase:"revise"}});
assert.equal(revised.status,0);
assert.equal(used(),12);
assert.equal(call({id:"1111111111111111",input}).status,1);
assert.equal(used(),12);
db.close();
console.log("offline gateway passed: shared 4 -> 10 -> 12; cache, identity, memory, feedback, payload and hard cap checked");
