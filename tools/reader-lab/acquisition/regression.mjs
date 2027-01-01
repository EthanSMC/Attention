// Existing project fixtures. This test has no live traffic, scripts, account
// authority, model calls or user content. It is a known regression set.
import path from "node:path";
import fs from "node:fs";
import {fileURLToPath} from "node:url";
import {projectModules} from "./local.mjs";
import {productionOracle} from "../baseline.mjs";
import {digest} from "../contract.mjs";
import {visibleArticle,normalize} from "./capture.mjs";
import {visibleNoteRegion} from "./private-client.mjs";
import {selectedReader} from "./audit.mjs";
import {store} from "./replay.mjs";

function observeBody(site,part) {
  if(!part||part.blocked)return null;
  if(site==="wx")return {rows:part.lines,tags:0,heading:!!part.title,integrity:part.paintMatches};
  const rows=part.author.filter(r=>r.role==="text").flatMap(r=>r.value.split(/\r?\n/u)).filter(t=>normalize(t));
  return {rows,tags:part.author.filter(r=>r.role==="topic").length,
    heading:!!part.heading,integrity:part.expanded};
}
const units=s=>[...normalize(s)].length;
async function assessCase(page,fixture,raw,oracle,driver,key) {
  const html=raw.toString("utf8"),site=fixture.source;
  if(digest(raw)!==fixture.sha256||!["wx","xhs"].includes(site))throw Error("changed_fixture");
  const old=await oracle({id:key,site,html});
  if(old.body.replace(/\s+/gu,"").length!==fixture.textLengthSansWhitespace||
     (old.action==="read")!==(fixture.current==="article"))throw Error("changed_oracle");
  await page.setContent(html,{waitUntil:"domcontentloaded"});
  const fn=site==="wx"?visibleArticle:visibleNoteRegion;
  const a=observeBody(site,await page.evaluate(fn)),b=observeBody(site,await page.evaluate(fn));
  const content=normalize(a?.rows.join("")??"");
  const inline=await page.evaluate(driver.readPlatformPage,{site:site==="wx"?"wechat_official_article":"xiaohongshu",
    id:/data-note-id=["']([a-z0-9_-]+)["']/iu.exec(html)?.[1]??"sample"});
  const stable=!!a&&!!b&&JSON.stringify(a)===JSON.stringify(b);
  // Independent check on these fixed public pages. The cloned DOM is
  // discarded, not used as a source of additional selected text.
  let topicOnly=false;
  if(site==="xhs"&&a?.tags&&content&&old.action==="read") {
    const separate=await page.evaluate(()=>{
      const nodes=globalThis.document.querySelectorAll("#detail-desc");
      if(nodes.length!==1)return null;
      const original=nodes[0],clone=original.cloneNode(true);
      const tags=[...clone.querySelectorAll("a.tag")].filter(el=>el.textContent.trim().startsWith("#"));
      for(const t of tags)t.remove();
      return {whole:original.innerText,clean:clone.textContent,count:tags.length};
    });
    topicOnly=separate?.count===a.tags&&normalize(separate.whole)===normalize(old.body)&&
      normalize(separate.clean)===content;
  }
  const stats={key,site,original:old.action==="read",stable,visibleRoot:!!a,available:!!content,
    heading:!!a?.heading,complete:!!a?.integrity,tags:a?.tags??0,withoutSpace:units(content),
    matchesVisibleReader:content.length>0&&content===normalize(inline.text??""),
    matchesOriginal:content.length>0&&content===normalize(old.body??""),topicOnly};
  if(!content||!stable||!a.integrity||a.tags>20||a.rows.length>480)return {stats};
  return {stats,trace:{key,site,partition:"check",server:site==="wx"?"verification_required":"source_not_found",
    channel:site==="wx"?"visible":"app_only",stable:true,matched:true,lines:a.rows.map(units),tags:a.tags}};
}

export async function regress(source,dir) {
  const index=fs.readFileSync(path.join(source,"platform-cases.jsonl"),"utf8").trim().split(/\n/u).map(x=>JSON.parse(x));
  if(index.length!==19)throw Error("unexpected_count");
  const oracle=productionOracle(path.join(source,"index.cjs"));
  const driver=await projectModules(),select=await selectedReader(dir);
  const browser=await driver.chromium.launch({channel:"chromium",chromiumSandbox:true,headless:true});
  const snapshots=[];
  try{
    const ctx=await browser.newContext({offline:true,javaScriptEnabled:false,permissions:[],serviceWorkers:"block",acceptDownloads:false});
    await ctx.route("**/*",r=>r.abort());
    const page=await ctx.newPage();
    for(const [i,entry] of index.entries()){
      const raw=fs.readFileSync(path.join(source,"public-html",i+".html"));
      snapshots.push(await assessCase(page,entry,raw,oracle,driver,"P"+String(i+1).padStart(2,"0")));
    }
  }finally{await browser.close();}
  const rows=snapshots.flatMap(x=>x.trace?[x.trace]:[]);
  const selected=await select({version:1,content:"visible_structure_only",rows});
  const results=snapshots.map(({stats:s,trace})=>{
    const decision=selected[s.site].find(t=>t.key===s.key);
    const prefix=s.site==="wx"?1:2;
    const completeSelection=!!trace&&!!decision&&!decision.error&&!decision.veto&&
      decision.take.length===trace.lines.length&&decision.take.every((n,i)=>n===i+prefix);
    const previousEquivalent=completeSelection&&s.matchesOriginal;
    // Unknown identities in a fixture never confer permission to follow a
    // link. Record disagreements without overwriting a successful baseline.
    const novelNeedsReview=!s.original&&completeSelection;
    return {...s,completeSelection,previousEquivalent,novelNeedsReview};
  });
  const count=pred=>results.filter(pred).length;
  return {tier:"known_public_offline",live:false,cases:results.length,
    previousPositive:count(t=>t.original),exact:count(t=>t.previousEquivalent),
    topicsSeparated:count(t=>t.completeSelection&&t.topicOnly),
    differingBeyondTopics:count(t=>t.original&&!t.previousEquivalent&&!(t.completeSelection&&t.topicOnly)),
    positiveSelections:count(t=>t.original&&t.completeSelection),unavailable:count(t=>!t.visibleRoot),
    review:count(t=>t.novelNeedsReview),neverReplace:count(t=>t.original&&!t.previousEquivalent),
    results};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const [fixtures,dir,out]=process.argv.slice(2);
  regress(fixtures,dir).then(r=>{
    store(out,r);
    const {results,...summary}=r;
    console.log(summary);
    console.log(results.map(x=>[x.key,x.completeSelection,x.previousEquivalent,x.tags].join("-")).join(" "));
  }).catch(e=>{console.error(/^[a-z_0-9]{3,45}$/u.test(e.message)?e.message:"public_check_failed");process.exitCode=1;});
}
