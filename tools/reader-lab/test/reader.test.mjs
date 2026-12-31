import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {frame} from "../frames.mjs";
import {parseReader,prune,syntaxCheck} from "../contract.mjs";
import {initialize,run} from "../sandbox.mjs";
import {cases,replaySignals} from "../cases.mjs";
import {measure} from "../evaluate.mjs";
import {feedbackFor,taskSchema,parseReply} from "../protocol.mjs";
import {approaches} from "../approaches.mjs";
import {scoped} from "../ownership.mjs";
import {accessOnly} from "../main.mjs";
await initialize();

test("input boundary supplies no DOM object, credentials, source attributes or hidden text",()=>{
  const view=frame("wx",'<main><section class="story"><p>公开说明</p><script>secretScript()</script><p hidden>secretHidden</p><p style="display:none">secretCSS</p><a href="https://example.com/secretPath">链接</a></section></main>');
  assert.deepEqual(view.blocks.map(b=>b.text),["公开说明","链接"]);
  assert(!/secret|example\.com/.test(JSON.stringify(view)));
  assert.equal(view.blocks[0].path.length,view.blocks[0].ancestry.length);
});
test("no body or extra view can be recovered from a gated frame",()=>{
  for(const gate of ["verify","login","unavailable","denied","gone","unverified","transient"]){
    const sample={frame:frame("wx","<article>Private</article>",gate,true)};
    assert.equal(sample.frame.blocks.length,0);
    assert(!sample.frame.renderable);
    for(const [action,ids] of [["read","0"],["render",""]]){
      const r=run('function read(p){return {action:"'+action+'",take:['+ids+']}}',sample);
      assert.equal(r.error,"forbidden_action");
      assert.equal(r.body,"");
    }
  }
});
test("stops unbounded computation and resumes cleanly with a fresh heap",()=>{
  const s={frame:frame("wx","<p>普通正文</p>")};
  const r=run("function read(p){for(;;){}}",s);
  assert.equal(r.error,"runtime_rejected");
  assert.equal(run('function read(p){return {action:"read",take:[0]}}',s).body,"普通正文");
});
test("dynamic module access, appended programs and invented text fail",()=>{
  for(const code of [
    'function read(p){return import("fs")}',
    "function read(p){return 1} read({})",
    "function read(p){return process.env}",
    "function read(p){return fetch('/test')}",
    "async function read(p){return null}",
    "function read(p){} function extra(){}",
    "x".repeat(6001),
  ]) assert.throws(()=>parseReader(code));
  assert.equal(run('function read(p){return {action:"read",take:[0],body:"extra"}}',
    {frame:frame("wx","<p>body</p>")}).error,"bad_output");
});
test("forbids reordering, duplicates, fabricated references and empty successes",()=>{
  const sample={frame:frame("xhs","<p>a</p><p>b</p>")};
  for(const take of [[1,0],[0,0],[5],[]]) {
    const code='function read(p){return {action:"read",take:'+JSON.stringify(take)+'}}';
    assert.equal(run(code,sample).error,"invalid_indexes");
  }
});
test("never performs a network operation for render, at most one supplied second view",()=>{
  const sample=cases().find(s=>s.rendered);
  assert.deepEqual(run(scoped.code,sample).path,["render","read"]);
  assert.equal(run('function read(p){return {action:"render",take:[]}}',sample).error,"render_unavailable");
  assert.equal(run('function read(p){return {action:"render",take:[]}}',{frame:sample.rendered}).error,"render_unavailable");
});
test("two sibling articles must not be merged; a caption must be distinguished from gallery controls",()=>{
  for(const row of cases().filter(r=>["ambiguous","empty"].includes(r.layout))){
    assert.equal(run(scoped.code,row).action,"insufficient");
  }
  assert(run(scoped.code,cases().find(r=>r.layout==="columns")).body.length>0);
});
test("real observation counts do not pretend to recover a document",()=>{
  const counts=accessOnly({rows:[
    {source:"wechat_official_article",code:"verification_required"},
    {source:"wechat_official_article",code:"verification_required",reused:true},
    {source:"xiaohongshu",code:"login_required"},
    {source:"xiaohongshu",code:"source_not_found"},
  ]});
  assert.deepEqual(counts,{wxVerify:1,xhsLogin:1,xhsUnavailable:1});
  for(const sample of replaySignals(counts))assert.equal(run(scoped.code,sample).body,"");
});
test("the writer can only receive a strict, non-content feedback packet",()=>{
  const c=cases()[0];c.prior={action:"insufficient",body:"",gate:"open"};c.before=false;
  const r=feedbackFor({code:scoped.code,dev:measure(scoped.code,[c])});
  const value={phase:"revise",feedback:[r],formatFailure:false,priorPatterns:[],access:{wxVerify:1,xhsLogin:0,xhsUnavailable:1}};
  assert(taskSchema.safeParse(value).success);
  assert(!JSON.stringify(r).includes(c.target));
  for(const v of [{...value,account:"test"},{...value,feedback:[{...r,url:"example.org"}]},
    {...value,feedback:[{...r,signals:[{...r.signals[0],text:"test"}]}]}])assert(!taskSchema.safeParse(v).success);
});
test("independent hypotheses and a typed probe are required",()=>{
  const v={approaches:approaches.map(p=>({method:p.difference,probe:p.probe,abandon:p.reject})),
    readers:[{name:"new code",code:scoped.code,probe:{site:"xhs",layout:"empty",noise:"before",paragraphs:2}}]};
  assert.equal(parseReply(JSON.stringify(v),"draft").readers.length,1);
  assert.throws(()=>parseReply(JSON.stringify({...v,approaches:v.approaches.slice(0,4)}),"draft"));
  v.readers[0].probe.expected="spoof";
  assert.throws(()=>parseReply(JSON.stringify(v),"draft"));
});
test("deletion probes remain valid JS and do not include shell or API transport",()=>{
  const variants=prune('function read(p){const unused=3;return {action:"stop",take:[]}}');
  assert.equal(variants.length,1);
  assert(!variants[0].includes("unused"));
  const bundle=readFileSync(new URL("../dist/lab.cjs",import.meta.url),"utf8");
  assert(!bundle.includes("api.deepseek.com"));
  assert(!bundle.includes("/run/secrets/"));
});

test("only repairs bounded punctuation and validates each reader separately",()=>{
  const missing='function read(p){if(!p.blocks.length)return{action:"insufficient",take:[]}var k=0;return {action:"read",take:[k]}}';
  const extra='function read(p){if(!p.blocks.length){return {action:"stop",take:[]};}}return {action:"read",take:[0]}}';
  assert.equal(syntaxCheck(missing).changes[0].edit,"insert_semicolon");
  assert.equal(syntaxCheck(extra).changes[0].edit,"remove_redundant_brace");
  assert.throws(()=>syntaxCheck(missing.replace("var k=0","var k=process.env")));
  const valid={name:"valid",code:scoped.code,probe:{site:"xhs",layout:"native",noise:"both",paragraphs:1}};
  const packet={approaches:[],readers:[{...valid,code:"invalid"},valid]};
  const parsed=parseReply(JSON.stringify(packet),"revise");
  assert.deepEqual(parsed.rejected,[0]);
  assert.equal(parsed.readers[0].code,scoped.code);
});
