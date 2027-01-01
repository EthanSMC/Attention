import fs from "node:fs";
import {randomBytes} from "node:crypto";
import {createRequire} from "node:module";
import path from "node:path";
import {digest} from "./sandbox.mjs";
import {buildFixture} from "./cases.mjs";
import {comparable} from "./frames.mjs";

export const readerHash="3cfa99b587d98f464f57940ad5124c610fbcd8457e23ca34ba85fce857b6ff6c";
const statuses={verification_required:"verify",login_required:"login",access_denied:"denied",
  source_gone:"gone",source_not_found:"unavailable",permission_revoked:"denied",unsafe_source:"unverified"};
const recover={verify:"verify",login:"login",denied:"stop",gone:"stop",unavailable:"refresh_link",unverified:"stop"};

export function productionOracle(file) {
  if(digest(fs.readFileSync(file))!==readerHash)throw new Error("unverified_baseline");
  process.env.NODE_ENV="test";
  const {createApp}=createRequire(path.join(process.cwd(),"lab.cjs"))(path.resolve(file));
  const secret=randomBytes(32).toString("hex");
  return async({site,html,id,gate})=>{
    if(gate&&gate!=="open")return {body:"",action:gate==="unavailable"?"stop":recover[gate]??"retry",gate};
    const noteId=/data-note-id=["']([a-z0-9_-]+)["']/iu.exec(html)?.[1] ??
      /<link[^>]+(?:explore\/|discovery\/item\/)([a-z0-9_-]+)/iu.exec(html)?.[1] ?? "sample";
    const kind=site==="wx"?"wechat_official_article":"xiaohongshu";
    const url=site==="wx"?"https://mp.weixin.qq.com/s/test":"https://www.xiaohongshu.com/explore/"+noteId;
    const app=createApp(secret,{browser:null,fetchOperation:async()=>({
      status:200,body:html,contentType:"text/html",redirects:[],finalUrl:url,
    })});
    const res=await app.request("/v1/read",{method:"POST",headers:{
      authorization:"Bearer "+secret,"content-type":"application/json",
    },body:JSON.stringify({sourceKind:kind,url,attempt_ref:id,request_ref:"offline-evaluation"})});
    if(!res.ok)throw new Error("oracle_failed");
    const r=await res.json();
    const stop=statuses[r.code];
    return {action:r.outcome==="ready"?"read":stop?recover[stop]:"insufficient",
      gate:stop??"open",body:r.temporary_text??"",code:r.code??null};
  };
}

export async function publicCases(fixtureDir,manifest,oracle) {
  if(!fixtureDir||!manifest)return [];
  const pinned=fs.readFileSync(manifest,"utf8").trim().split("\n").map(line=>JSON.parse(line));
  if(pinned.length!==19)throw new Error("unexpected_fixture_count");
  const output=[];
  for(const [n,entry] of pinned.entries()){
    const raw=fs.readFileSync(path.join(fixtureDir,n+".html"));
    if(digest(raw)!==entry.sha256)throw new Error("changed_public_fixture");
    const site=entry.source==="wx"?"wx":"xhs";
    const spec={id:"P"+String(n+1).padStart(2,"0"),site,html:raw.toString("utf8")};
    const prior=await oracle(spec);
    if((entry.current==="article")!==(prior.action==="read") ||
      prior.body.replace(/\s+/gu,"").length!==entry.textLengthSansWhitespace)throw new Error("oracle_changed");
    const sample=buildFixture({...spec,action:prior.action,gate:prior.gate,target:prior.body,layout:"public"},spec.id);
    sample.prior=prior;
    // No new signals from ambiguous public negatives are trusted as labels.
    if(comparable(prior.body)&&!sample.frame.blocks.length)throw new Error("visible_snapshot_missing_"+spec.id);
    output.push(sample);
  }
  return output;
}
