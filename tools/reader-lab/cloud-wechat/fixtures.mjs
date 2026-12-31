// Replay already-published fixture HTML. No remote navigation or recording of text.
// Only article-region counts and independent match flags reach the evaluator.
import {createRequire} from "node:module";
import {join} from "node:path";
import {readFileSync,writeFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {fileURLToPath} from "node:url";
import {visibleArticle,normalize,articleBlocks} from "../acquisition/capture.mjs";
import {readPlatformPage} from "../../../packages/content-reader/src/platform-dom.ts";

const root=process.env.ATTENTION_FIXTURE_ROOT||fileURLToPath(new URL("../../..",import.meta.url));
const requireAtProject=createRequire(join(root,"apps/browser-agent/package.json"));
const {chromium}=requireAtProject("playwright");
const sizes=s=>[...normalize(s)].length;
const manifest=readFileSync(join(root,"docs/benchmarks/2026-12-30-chinese-reader/platform-cases.jsonl"),"utf8")
  .trim().split("\n").map(x=>JSON.parse(x));
const archive=join(root,"output/reader-tests/2026-12-31/experiment/offline-environment.tar");
const controls=JSON.parse(readFileSync(join(root,"output/reader-tests/2026-12-31/acquisition/public-regression-after.json"),"utf8")).results;
async function replay(){
  const cases=[];
  if(manifest.length!==19||controls.length!==19)throw Error("manifest");
  const b=await chromium.launch({channel:"chromium",headless:true,chromiumSandbox:true,
    args:["--disable-background-networking","--disable-quic","--disable-sync","--disable-extensions"]});
  try{
    const ctx=await b.newContext({offline:true,javaScriptEnabled:false,permissions:[],serviceWorkers:"block",acceptDownloads:false});
    await ctx.route("**/*",r=>r.abort());
    const page=await ctx.newPage();
    for(const [i,entry] of manifest.entries()){
      if(entry.source!=="wx")continue;
      const data=execFileSync("/usr/bin/tar",["-xOf",archive,"public-html/"+i+".html"],{maxBuffer:3_000_000});
      if(createHash("sha256").update(data).digest("hex")!==entry.sha256)throw Error("checksum");
      await page.setContent(data.toString("utf8"),{waitUntil:"domcontentloaded"});
      const a=await page.evaluate(visibleArticle),c=await page.evaluate(visibleArticle);
      const inline=await page.evaluate(readPlatformPage,{site:"wechat_official_article",id:"slug:fixture",maxCharacters:80000});
      const external=await page.evaluate(()=>{
        const els=[...globalThis.document.querySelectorAll("link[rel=canonical],link[rel=alternate],a#js_view_source")];
        return els.filter(el=>{
          try {const u=new URL(el.getAttribute("href"));return u.protocol==="https:"&&u.hostname!=="mp.weixin.qq.com";}
          catch{return false;}
        }).length;
      });
      const s=normalize(a?.lines.join("")??"");
      const agree=!!s&&!!inline.text&&normalize(inline.text)===s;
      const stable=!!a&&!!c&&JSON.stringify(a)===JSON.stringify(c);
      const titleMatch=!!a?.title&&!!inline.title&&normalize(a.title)===normalize(inline.title);
      const complete=!!(stable&&agree&&a.paintMatches&&c.paintMatches&&!inline.code);
      const blocks=a?.lines.length?articleBlocks(a.lines.filter(t=>normalize(t))).map(sizes):[];
      const truth=controls[i];
      if(truth.site!=="wx"||truth.original!==(entry.current==="article"))throw Error("contradiction");
      cases.push({key:truth.key,expected:truth.original,expectedUnits:truth.withoutSpace,units:sizes(s),
        stable,complete,agree,heading:titleMatch,paint:!!a?.paintMatches,blocked:!!inline.code,
        endToEndPrior:complete&&titleMatch&&s.length>=60&&s.length<=80000,
        originLinks:external,blocks});
    }
    if(cases.length!==12)throw Error("size");
    writeFileSync(process.argv[2],JSON.stringify(cases,null,2)+"\n",{mode:0o600,flag:"wx"});
    console.log("offline",cases.length,"previous positives",cases.filter(c=>c.expected).length,
      "strict",cases.filter(c=>c.endToEndPrior).length,"agreement",cases.filter(c=>c.complete).length);
  }finally{await b.close();}
}
replay().catch(()=>{console.error("fixture_mismatch");process.exitCode=1;});
