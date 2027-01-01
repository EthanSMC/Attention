import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {approaches} from "../approaches.mjs";
import {scoped} from "../ownership.mjs";
import {digest} from "../contract.mjs";
import {start} from "../main.mjs";
import {taskSchema} from "../protocol.mjs";

test("stages an offline two-turn experiment, seals once, replays and never publishes",
  {skip:!process.env.FIXTURE_DIR,timeout:45000}, async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"reader-test-"));
  try{
    for(const file of ["index.cjs","platform-cases.jsonl","signals.json","public-html"]){
      fs.cpSync(path.resolve(process.env.FIXTURE_DIR,file),path.join(root,file),{recursive:true});
    }
    const id="0123456789abcdef";
    const task=await start(["draft",root,id]);
    function reply(phase,programs){
      const probe={site:"xhs",noise:"after",layout:"figure",paragraphs:2};
      const raw=JSON.stringify({approaches:phase==="draft"?
        approaches.map(p=>({method:p.difference,probe:p.probe,abandon:p.reject})):[],
        readers:programs.map(p=>({name:p.name,code:p.code,probe}))});
      const record={phase,access:task.access,digest:digest(raw),raw,model:"fixture",used:0};
      fs.writeFileSync(path.join(root,phase+"-reply.json"),JSON.stringify(record));
    }
    reply("draft",[approaches[0],approaches[1]]);
    assert.equal((await start(["revise",root,id])).candidates,2);
    const data=fs.readFileSync(path.join(root,"revise-task.json"),"utf8");
    const request=taskSchema.parse(JSON.parse(data).input);
    assert.equal(request.feedback.length,2);
    assert(!/https?:|sha256|is_member|collection_id|target|holdout|沉浸|正文记录/u.test(data));
    reply("revise",[scoped]);
    const verdict=await start(["freeze",root,id]);
    assert.equal(verdict.serving,false);
    assert.equal(verdict.recovered,0);
    assert.equal(verdict.public.broken,0);
    assert.equal(verdict.approvedForReview,true);
    assert.equal((await start(["replay",root,id])).reproducible,true);
    await assert.rejects(start(["freeze",root,id]),/already_frozen/u);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});
