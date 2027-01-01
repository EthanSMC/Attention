// The Mac acts only on an already claimed collection. Never forward generic
// HTTP traffic or allow a URL from an article to authorize another page.
import {spawn} from "node:child_process";
import {localReaderHost} from "./host.mjs";
import {createInterface} from "node:readline";
import {setTimeout as pause} from "node:timers/promises";
import {setTimeout,clearTimeout} from "node:timers";
import {installArticleRequestGate} from "../../apps/browser-agent/src/article-request-gate.ts";
import {allowedResource} from "../../apps/browser-agent/src/network-policy.ts";
import {readPlatformPage} from "../../packages/content-reader/src/platform-dom.ts";
import {platformTarget} from "../../packages/content-reader/src/platform-target.ts";
import {readWeChatEvidence,inspectPair} from "../../tools/reader-lab/acquisition/capture.mjs";
import {wechatLink,presentation} from "../../tools/reader-lab/cloud/presentation.mjs";
import {chromium} from "playwright-core";

let stopping=false,child,browser;
const writeSignal=tag=>process.stdout.write(tag+"\n");
const blocked=new Set(["verification","blocked","needs_login"]);
async function execute(job,fixture){
  const source=wechatLink(job);
  const flags=["--disable-quic","--disable-background-networking","--disable-extensions",
    "--disable-sync","--mute-audio","--force-webrtc-ip-handling-policy=disable_non_proxied_udp"];
  let context,gate,state=null;
  // A normal anonymous Mac browser uses this Mac's existing HTTPS route.
  // It has no proxy listener. Validate both the whole context (including
  // popup/worker requests) and each redirect of the one permitted page.
  const controller=new AbortController();
  const max=setTimeout(()=>{controller.abort();void browser?.close().catch(()=>{});},62000);
  try{
    browser=await chromium.launch({channel:"chromium",headless:true,chromiumSandbox:true,timeout:22000,args:flags});
    if(stopping)return {state:"unavailable"};
    context=await browser.newContext({acceptDownloads:false,permissions:[],serviceWorkers:"block"});
    await context.routeWebSocket("**/*",socket=>socket.close());
    const p=await context.newPage();
    context.on("page",other=>{if(other!==p)void other.close().catch(()=>{});});
    p.on("dialog",d=>void d.dismiss().catch(()=>{}));
    p.on("download",d=>void d.cancel().catch(()=>{}));
    if(fixture)await context.setOffline(true);
    let requests=0;
    await context.route("**/*",async route=>{
      try {
        const req=route.request(),kind=req.resourceType();
        const onlySource=["document","xhr","fetch"].includes(kind);
        if(++requests>300||req.method()!=="GET"||req.frame()!==p.mainFrame()||
            !["document","script","stylesheet","image","font","xhr","fetch"].includes(kind)||
            !allowedResource(req.url(),source,onlySource))return await route.abort();
        if(fixture)return req.url()===source?
          await route.fulfill({contentType:"text/html; charset=utf-8",body:fixture}):await route.abort();
        await route.continue();
      } catch {await route.abort().catch(()=>{});}
    });
    p.on("request",req=>{
      try{
        const u=new URL(req.url());
        if(req.resourceType()==="document"&&req.frame()===p.mainFrame()&&
            u.origin==="https://mp.weixin.qq.com"&&u.pathname==="/mp/wappoc_appmsgcaptcha"){
          state="verification";void p.close().catch(()=>{});
        }
      }catch{/* already closed */}
    });
    gate=await installArticleRequestGate(await context.newCDPSession(p),source);
    p.on("response",r=>{
      try{
        if(r.frame()!==p.mainFrame()||r.request().resourceType()!=="document")return;
        const url=new URL(r.url());
        if(url.pathname==="/mp/wappoc_appmsgcaptcha")state="verification";
        if([403,429].includes(r.status()))state="blocked";
        if(state)void p.close().catch(()=>{});
      }catch{/* disposed page */}
    });
    const res=await p.goto(source,{waitUntil:"domcontentloaded",timeout:23500});
    if(state)return {state};
    if(!res?.ok()||p.url()!==source)return {state:"unresolved"};
    await pause(1200);
    const scope=platformTarget(source,"wechat_official_article",source);
    if(!scope||"code" in scope)return {state:"unresolved"};
    const current=await p.evaluate(readPlatformPage,{...scope,maxCharacters:80000});
    if(current.code==="verification_required")return {state:"verification"};
    if(current.code==="login_required")return {state:"needs_login"};
    if(current.code==="access_denied"||current.code==="rate_limited")return {state:"blocked"};
    const driver={readPlatformPage,platformTarget};
    const a=await readWeChatEvidence(p,source,driver);
    await pause(1350);
    const b=await readWeChatEvidence(p,source,driver);
    const proof=inspectPair(a,b);
    if(!proof.matched||!proof.stable||p.url()!==source||controller.signal.aborted||state)
      return {state:state??"unresolved"};
    const card=presentation(a.title,a.lines,[]);
    if(card.state==="ready"&&card.chars!==proof.chars)return {state:"failed"};
    return card;
  } catch(e){
    return {state:state??(e.name==="TimeoutError"||controller.signal.aborted?"timeout":"unresolved")};
  }finally{
    clearTimeout(max);
    await context?.close().catch(()=>{});
    await browser?.close().catch(()=>{});browser=undefined;
    await gate?.close();
  }
}
async function connected(){
  const remote=localReaderHost();
  const args=["-T","-o","BatchMode=yes","-o","StrictHostKeyChecking=yes","-o","UpdateHostKeys=no",
    "-o","ForwardAgent=no","-o","ClearAllForwardings=yes","-o","IdentitiesOnly=yes",
    "-o","ConnectTimeout=12","-o","ConnectionAttempts=2","-o","ServerAliveInterval=30",
    "-o","ServerAliveCountMax=3","-i",remote.identity,
    remote.target,"/usr/bin/python3 -I -B /opt/attention-owner-reader/device.py"];
  child=spawn("/usr/bin/ssh",args,{stdio:["pipe","pipe","ignore"]});
  child.stdin.on("error",()=>{});
  const incoming=createInterface({input:child.stdout,crlfDelay:Infinity});
  let first=true,ack=false;
  child.on("error",()=>incoming.close());
  try{
    for await(const message of incoming){
      if(stopping||message.length>6500)return;
      const data=JSON.parse(message);
      if(first){
        if(data.state!=="connected"||data.version!==1)return;
        first=false;writeSignal("connected");continue;
      }
      if(ack){
        if(Object.keys(data).join()!=="saved"||typeof data.saved!=="string")return;
        ack=false;
        writeSignal(blocked.has(data.saved)?"paused":data.saved==="ready"?"accepted":"not_ready");
        continue;
      }
      if(data.site!=="wx"||Object.keys(data).some(k=>!["site","canonical","direct"].includes(k)))return;
      wechatLink(data);
      writeSignal("reading");
      const card=await execute(data);
      if(child.exitCode!==null||stopping)return;
      ack=true;
      child.stdin.write(JSON.stringify(card)+"\n");
    }
  }finally{incoming.close();child.kill();child=undefined;}
}
async function main(){
  if(process.platform!=="darwin")throw Error("mac_only");
  if(process.argv[2]==="--rehearse"){
    const job={site:"wx",canonical:"https://mp.weixin.qq.com/s/"+"a".repeat(22)};
    const title='<h1 id="activity-name">合成文章测试</h1>';
    const paragraph="夏季林场要在清晨测量空气温度，并结合降水情况调整灌溉时间。";
    const normal=title+'<div id="js_content"><section><p>'+paragraph.repeat(8)+
      '</p><p>清晨比正午的水分损失少，记得及时记录数据。</p></section></div>';
    const good=await execute(job,normal);
    const challenge=await execute(job,'<div id="js_verify">请完成安全验证</div>');
    if(good.state!=="ready"||!good.brief||!good.labels?.length||challenge.state!=="verification"){
      writeSignal(JSON.stringify([good.state,challenge.state]));throw Error("rehearsal");
    }
    writeSignal("offline_verified");return;
  }
  if(process.argv[2]==="--preflight"){
    const rl=createInterface({input:process.stdin,crlfDelay:Infinity});
    for await(const row of rl){
      const item=JSON.parse(row);
      if(!/^A0[1-4]$/u.test(item.key))throw Error("out_of_scope");
      const card=await execute(item);
      writeSignal(JSON.stringify({key:item.key,status:card.state,chars:card.chars??0,
        excerpt:Array.from(card.brief??"").length,labels:card.labels?.length??0}));
      if(blocked.has(card.state))break;
      if(item.key!=="A04")await pause(4500);
    }
    rl.close();return;
  }
  if(process.argv[2]!=="--foreground")throw Error("foreground_only");
  while(!stopping){
    try{await connected();}catch{/* no link or content in logs */}
    if(!stopping){writeSignal("disconnected");await pause(14000);}
  }
}
function finish(){
  if(stopping)return;
  stopping=true;
  child?.kill();void browser?.close().catch(()=>{});
  setTimeout(()=>process.exit(0),1700).unref();
}
process.on("SIGTERM",finish);process.on("SIGINT",finish);
if(process.env.ATTENTION_LOCAL_PARENT==="yes"){
  process.stdin.resume();process.stdin.once("end",finish);
}
process.stdout.on("error",finish);
main().catch(()=>{writeSignal("failed");process.exitCode=1;});
