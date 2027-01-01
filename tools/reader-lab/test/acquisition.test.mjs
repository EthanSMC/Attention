import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,realpathSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {articleBlocks,inspectPair,materialize,noteEnvelope,officialCard,officialNoteId,normalize} from "../acquisition/capture.mjs";
import {intake,runBatch} from "../acquisition/system.mjs";
import {officialClient,authorRegion} from "../acquisition/private-client.mjs";
import {mediaMetrics,mediaSequence} from "../acquisition/media.mjs";
import {traces,synthetic,realFrames} from "../acquisition/cases.mjs";
import {oracle,pairResults} from "../acquisition/experiments.mjs";
import {initialize,selectObservation} from "../sandbox.mjs";
import {digest} from "../contract.mjs";
import {choose,measure} from "../acquisition/evaluate.mjs";
import {parseCandidates,prompt} from "../acquisition/research.mjs";
import {researchRequest,counts} from "../acquisition/request.mjs";
import {prepare,dispatch} from "../acquisition/campaign.mjs";
import {openWeChatArticle} from "../acquisition/wechat.mjs";
await initialize();

const id="00112233445566778899aabb",expected={id,title:"合成标题"};
const x="https://www.xiaohongshu.com/explore/"+id;
const wx="https://mp.weixin.qq.com/s/fixtureArticle";
const card={visible:true,label:expected.title,href:x.replace("explore","search_result")+"?one=ignored",handle:4};
const text="正文内容".repeat(20);
const caption={location:card.href,heading:expected.title,visible:true,expanded:true,boundary:true,
  author:[{role:"text",visible:true,value:"第一行\n\n第二行"},{role:"topic"}]};
const wxCase={key:"A01",site:"wx",channel:"visible",server:"verification_required",lines:[80],
  matched:true,stable:true,partition:"develop"};
const xCase={key:"A02",site:"xhs",channel:"app_only",server:"source_not_found",lines:[3,3],
  matched:true,stable:true,partition:"develop",tags:1};
const data={version:1,content:"visible_structure_only",rows:[wxCase,xCase,
  {...wxCase,key:"B02",partition:"check"},{...xCase,key:"B03",partition:"check"}]};
const collector={
  extractUrlsFromText:v=>v.match(/https?:\/\/\S+/gu)??[],
  findDangerousUrlParameters:v=>new URL(v).searchParams.has("session")?[{parameter:"session",location:"query"}]:[],
  classifySourceUrl:raw=>{const url=new URL(raw);return {adapter:{id:url.hostname==="mp.weixin.qq.com"?"wechat_official_article":
    url.hostname==="www.xiaohongshu.com"||url.hostname==="xhslink.cn"?"xiaohongshu":"generic_web"},
    classification:{kind:url.hostname==="xhslink.cn"?"shortlink":"content"}};},
};
const rows=[{key:"A01",value:wx},{key:"A02",value:x},{key:"B02",value:wx}];
const probe={lines:[text],agrees:true,title:"合成标题",reference:normalize(text)};
function fixture() {
  const grant=new Set([wx,x]),server=new Map([[wx,"verification_required"],[x,"source_not_found"]]);
  const known=new Map([[x,{...expected,source:x}]]);
  const official=officialClient({showResults:async()=>({cards:[card]}),
    openVerifiedCard:async(handle,key)=>{assert.equal(handle,4);assert.equal(key,id);return true;},
    observe:async()=>caption,release:async()=>{}});
  const select=packet=>{
    assert(!JSON.stringify(packet).match(/example|https?:|[一-龥]|[a-f0-9]{24}/u));
    return Object.fromEntries(["route","wx","xhs"].map(g=>[g,realFrames(g,packet,"check").map(r=>({key:r.key,take:r.want}))]));
  };
  select.plan=spec=>spec.map(r=>r.local?"local":r.official?"official":"refresh");
  return {entries:rows,collector,grant,server,known,official,openWx:async source=>({source,first:probe,second:probe}),select};
}

test("identity comes from the official HTTPS path, not a redirect query, deceptive origin or title",()=>{
  assert.equal(officialNoteId(card.href),id);
  for(const bad of [x.replace("https:","http:"),x.replace(".com/",".com.evil.test/"),
    x.replace("www.","someone@www."),x+"/other","https://www.xiaohongshu.com/?next="+x])
    assert.equal(officialNoteId(bad),null);
  assert.equal(officialCard(expected,[{...card,visible:false},card]),1);
  for(const cards of [[card,card],[{...card,href:x+"e"}],[{...card,label:"相似标题"}],[]])
    assert.equal(officialCard(expected,cards),null);
});
test("caption keeps continuations, rejects collapsed notes, title copies and topics",()=>{
  const body=noteEnvelope(expected,caption);
  assert.deepEqual(body.lengths,[3,3]);assert.equal(body.tags,1);
  for(const change of [{boundary:false},{location:x+"1"},{heading:"其他"},{expanded:false},{blocked:true},
    {author:[{role:"text",visible:true,value:"内容…"}]},{author:[{role:"ad",visible:true}]}])
    assert.throws(()=>noteEnvelope(expected,{...caption,...change}));
  assert.deepEqual(noteEnvelope(expected,{...caption,author:[{role:"text",visible:true,value:"合成标题\n#话题"}]}).lines,[]);
});
test("author root ends before controls, ambiguous continuations stop",()=>{
  const cells=[{role:"line",value:"甲"},{role:"continuation",value:"乙"},{role:"topic"},
    {role:"line",value:"丙"},{role:"time"},{role:"line",value:"评"}].map(row=>({...row,visible:true}));
  const view=authorRegion(cells);
  assert.equal(view.author[0].value,"甲\n乙");assert.equal(view.author.at(-1).value,"丙");
  assert.throws(()=>authorRegion(cells.slice(1)));
  assert.throws(()=>authorRegion(cells.slice(0,4)));
});
test("standalone status messages and a heading followed only by tags never count as text",()=>{
  for(const value of ["请完成安全验证","当前笔记暂时无法浏览","登录后查看全文","合成标题 #话题","[图片]"]){
    assert.throws(()=>noteEnvelope(expected,{...caption,author:[{role:"text",visible:true,value}]}),/no_prose/u);
  }
  const value="这篇笔记讨论登录后查看全文的使用体验。";
  assert.equal(noteEnvelope(expected,{...caption,author:[{role:"text",visible:true,value}]}).lines[0],value);
});
test("lossless offsets require in-order matching of every row on two observations",()=>{
  assert.equal(materialize(["甲","乙"],["甲","乙"],[0,1]),"甲\n乙");
  for(const bad of [[1,0],[0,0],[0],[0,1,2]])assert.throws(()=>materialize(["a","b"],["a","b"],bad));
  assert.throws(()=>materialize(["a","b"],["a","c"],[0,1]));
  assert.throws(()=>inspectPair(probe,{...probe,agrees:false}));
  assert.throws(()=>inspectPair(probe,{...probe,title:"另一篇"}));
});
test("long Chinese posts conserve all paragraphs and do not split surrogate pairs under the VM index budget",()=>{
  for(const n of [1,479,480,481,959,960,961,1800]){
    const lines=Array.from({length:n},(_,i)=>"段落"+i+"，保留重复句和符号 🌊");
    const blocks=articleBlocks(lines);
    assert(blocks.length<=480);
    assert.equal(materialize(blocks,blocks,blocks.map((_,i)=>i)),lines.join("\n"));
    assert.throws(()=>materialize(blocks,blocks,blocks.map((_,i)=>i).slice(1)));
  }
  assert.throws(()=>articleBlocks(["完整"," "]));
});
test("collector keeps separate entrances and filters hidden credentials or malformed shares",()=>{
  const p=intake([...rows,{key:"B03",value:wx+" "+x},{key:"B04",value:x+"?session=ignored"},
    {key:"B05",value:"https://outside.test/post"},{key:"B06",value:"http://xhslink.cn/t/fixture"}],collector);
  assert.equal(p.unique.length,3);
  assert.equal(p.mapping[2].sameEntry,"A01");assert.equal(p.mapping[3].reason,"ambiguous_input");
  assert.equal(p.mapping[4].reason,"unsupported_input");assert.equal(p.mapping[5].reason,"outside_focus");
  assert.throws(()=>intake([rows[0],rows[0]],collector));
});
test("fresh batch plans before reading and measures actual bodies separately from clicks",async()=>{
  const f=fixture(),seen=[];
  f.consume=(k,s)=>seen.push([k,s]);
  const out=await runBatch(f);
  assert.deepEqual(out.counts,{wx:{total:1,bodies:1},xhs:{total:1,bodies:1}});
  assert.deepEqual(seen,[["A01",text],["A02","第一行\n第二行"]]);
  assert(!/https?:|[一-龥]|[a-f0-9]{24}/u.test(JSON.stringify(out)));
  assert.equal(out.actions.length,2);
});
test("a revoked grant, gate or already complete record cannot trigger acquisition",async()=>{
  const f=fixture();let calls=0;
  f.openWx=()=>{calls++;throw Error()};f.official.results=f.openWx;
  f.blocked=new Set([wx]);f.grant.delete(x);
  assert.equal((await runBatch(f)).observationCount,0);assert.equal(calls,0);
  f.blocked.clear();f.server.set(wx,"ready");
  await runBatch(f);assert.equal(calls,0);
  f.server.set(wx,"verification_required");
  f.select.plan=()=>{f.grant.delete(wx);return ["local"];};
  await runBatch(f);assert.equal(calls,0);
});
test("unmatched short links never search by title, and duplicates need historical same-source proof",async()=>{
  const url="https://xhslink.cn/t/sample", f=fixture();let inspected=0;
  const inspect=f.official.inspect;f.official.inspect=(...p)=>{inspected++;return inspect(...p);};
  f.entries=[...rows,{key:"B07",value:url}];f.grant.add(url);f.server.set(url,"source_not_found");
  f.known.set(url,{...expected,source:url,historicMatch:{source:url,final:x+"e"}});
  const a=await runBatch(f);
  assert.equal(a.counts.xhs.bodies,1);assert.equal(a.rows.at(-1).reason,"unresolved_share");assert.equal(inspected,1);
  f.known.set(url,{...expected,source:url,historicMatch:{source:url,final:x}});
  const b=await runBatch(f);
  assert.equal(b.counts.xhs.bodies,2);assert.equal(inspected,2);
});
test("no account content or control text can turn a bad selection into a reported body",async()=>{
  const f=fixture();const good=f.select;
  f.select=packet=>{const a=good(packet);a.wx[0].take=[0];a.xhs[0].take.pop();return a;};
  f.select.plan=good.plan;
  const out=await runBatch(f);assert.equal(out.rows.filter(r=>r.read).length,0);
  f.select=good;
  f.official.inspect=async()=>({first:{...caption,author:[{role:"topic"}]},second:{...caption,author:[{role:"topic"}]},mediaVisible:true});
  const hidden=await runBatch(f);assert.equal(hidden.rows[1].stage,"media");assert.equal(hidden.rows[1].read,false);
});
test("metadata-only media, stale gallery previews, and repeated frames are separated",()=>{
  const m=mediaSequence({identity:id,count:2,kind:"gallery"});
  const s={id,ordinal:1,sourceOrdinal:1,restored:true,bytes:Buffer.from("image A")};
  assert.throws(()=>m.observe({...s,id:"other"}));assert.throws(()=>m.observe({...s,restored:false}));
  assert(m.observe(s).verified);
  assert.equal(m.observe({...s,ordinal:2,sourceOrdinal:2}).reason,"unchanged_preview");
  assert(m.observe({...s,ordinal:2,sourceOrdinal:2,bytes:Buffer.from("image B")}).verified);
  assert.deepEqual(m.finish(),{kind:"gallery",count:2,observed:2,distinct:2,allObserved:true,usableAsBody:false});
  assert.throws(()=>m.observe(s));
  const r=mediaMetrics({novelUnits:12,frames:[{ordinal:1,novelUnits:12,units:18,confidentLines:1,lowConfidence:3}]},"video");
  assert(!r.transcript&&!r.authorBody);
});
test("strict renderer rejects an unrelated destination before opening the tunnel",async()=>{
  const driver={sourcePolicy:s=>({source:s}),platformTarget:()=>({site:"wechat_official_article",id:"a"}),
    createEgressProxy:()=>{throw Error("never");}};
  for(const url of ["https://outside.test/s/abcdeftgh",wx+"?hidden=1","http://mp.weixin.qq.com/s/fakepost"])
    await assert.rejects(openWeChatArticle(url,driver),/invalid_input/u);
});
test("the signal schema rejects raw text, cross-split aliases and broken identities",()=>{
  assert.throws(()=>traces.parse({...data,rows:[{...wxCase,body:text}]}));
  assert.throws(()=>traces.parse({...data,rows:[xCase,{...xCase,key:"B03",partition:"check",alias:"A02"}]}));
  assert.throws(()=>traces.parse({...data,rows:[{...xCase,matched:false}]}));
  assert.throws(()=>traces.parse({...data,rows:[{...xCase,lines:[0]}]}));
});
test("synthetic reference labels agree before and after input perturbation",()=>{
  for(const group of ["route","wx","xhs"])for(const phase of ["develop","check"]){
    for(const x of synthetic(group,phase))assert.deepEqual(oracle(group,x.frame).want,x.want,group+" "+x.axis);
  }
});
test("the sandbox can only return offsets, typed detectors cannot authorize reads",()=>{
  const f=realFrames("xhs",data,"develop")[0].frame;
  for(const code of ['function read(p){return {action:"render",take:[]}}',
      'function read(p){return {action:"insufficient",take:[1]}}','function read(p){return {action:"read",take:[3,2]}}',
      'function read(p){return {action:"read",take:[99]}}','function read(p){return {action:"read",take:[0],value:42}}'])
    assert(selectObservation(code,f).error);
  const src='function read(p){return {action:"read",take:[2,3]}}';
  assert.deepEqual(choose(src,f).take,[2,3]);assert(selectObservation(src,f,true).error);
  assert.equal(measure(src,realFrames("xhs",data,"develop")).stats.exact,1);
  const a=pairResults([{key:"A02",status:"passed"}],[{key:"A02",status:"unsafe"}]);
  assert.equal(a.counts.regressed,1);
});
test("the structural VM still interrupts unbounded work after separate compilation",()=>{
  const frame=realFrames("wx",data,"develop")[0].frame;
  const runaway="function read(p){let i=0;for(;;)i++;}";
  assert.equal(selectObservation(runaway,frame).error,true);
  assert.deepEqual(selectObservation('function read(p){return {action:"read",take:[1]}}',frame),
    {error:false,take:[1]});
});
test("the writer receives only schema-checked metrics, previously stored code and known failure tags",()=>{
  const observed=counts(data.rows,"wx"),arg={phase:"draft",group:"wx",observed,memory:["author_topics"],feedback:[]};
  const r=researchRequest(arg);
  assert(!JSON.stringify(r.payload).includes(text));
  assert.throws(()=>researchRequest({...arg,memory:[text]}));
  assert.throws(()=>researchRequest({...arg,observed:{...observed,link:wx}}));
  assert.throws(()=>researchRequest({...arg,feedback:[{source:"untrusted"}]}));
  assert.throws(()=>prompt("wx","revise",observed,null,[{}]));
});
test("truncated optional tests are discarded only on a provider length stop",()=>{
  const q=JSON.stringify({ideas:[],readers:[{name:"example",probe:"authority",
    code:'function read(p){return {action:"insufficient",take:[]}}'}],detector:'function read(p){return {action:"read",take:[3]}}'});
  const partial=q.slice(0,-1)+',"test":"function read(p){';
  assert.equal(parseCandidates(partial,"revise","length").discardedTest,true);
  assert.throws(()=>parseCandidates(partial,"revise","stop"));
  assert.throws(()=>parseCandidates(partial,"draft","length"));
});
test("the ledger caches a receipt and never resends a failed transport",async()=>{
  const dir=realpathSync(mkdtempSync(path.join(tmpdir(),"attention-campaign-")));
  try{
    prepare(dir,"1234567890abcdef",data,["empty_media"]);
    let calls=0;
    const writer=async packet=>{
      calls++;
      const p=researchRequest(packet.acquisition);
      return {...p,raw:"{}",hash:digest("{}"),model:"deepseek-flash"};
    };
    assert.equal(await dispatch(dir,"wx","draft",writer),"received");
    assert.equal(await dispatch(dir,"wx","draft",writer),"cached");
    assert.equal(calls,1);
    const fail=async()=>{calls++;throw Error("interrupted");};
    await assert.rejects(dispatch(dir,"route","draft",fail),/interrupted/u);
    await assert.rejects(dispatch(dir,"route","draft",fail),/EEXIST/u);
    assert.equal(calls,2);
    assert(!readFileSync(path.join(dir,"wx.draft.reserved"),"utf8").includes("fixtureArticle"));
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
