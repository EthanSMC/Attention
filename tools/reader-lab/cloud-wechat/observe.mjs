// This code has the only page handle. The learning process receives numeric
// observations, never HTML, links, titles, browser storage or sign-in data.
import {createRequire} from "node:module";
import {networkInterfaces} from "node:os";
import {createInterface} from "node:readline";
import {setTimeout as pause} from "node:timers/promises";
import {spawn} from "node:child_process";
import {once} from "node:events";
import net from "node:net";
import {validateSample,phaseGate,publicProof,classify,terminal,origin,navRule} from "./policy.mjs";
import {readWeChatEvidence,inspectPair} from "../acquisition/capture.mjs";
import {screenSignals} from "../cloud/surface.mjs";
import {readPlatformPage} from "../../../packages/content-reader/src/platform-dom.ts";
import {platformTarget} from "../../../packages/content-reader/src/platform-target.ts";

const {chromium}=createRequire("/app/reader.cjs")("playwright-core");
const input=createInterface({input:process.stdin,terminal:false,crlfDelay:Infinity})[Symbol.asyncIterator]();
const send=notice=>process.stdout.write(JSON.stringify(notice)+"\n");
const receive=async()=>{const msg=await input.next();if(msg.done||msg.value.length>5500)throw Error("packet");return JSON.parse(msg.value);};
const mode=process.argv[2];
const simulated=mode==="rehearsal";
const widgetHosts=new Set(["ssl.captcha.qq.com","t.captcha.qq.com","captcha.gtimg.com","turing.captcha.qcloud.com"]);
let tunnel,ctx,browser,desktop;
async function setup(){
  if(process.getuid()===0||Object.keys(networkInterfaces()).some(i=>i!=="lo"))throw Error("namespace");
  if(!simulated){
    tunnel=net.createServer(sock=>{
      const client=net.createConnection("/relay/connect.sock");
      const close=()=>{client.destroy();sock.destroy();};
      sock.on("error",close);client.on("error",close);
      sock.once("close",close);client.once("close",close);sock.pipe(client);client.pipe(sock);
    });
    await new Promise((resolve,reject)=>{tunnel.once("error",reject);tunnel.listen(0,"127.0.0.1",resolve);});
  }
  browser=await chromium.launch({
    executablePath:"/opt/browser/lib/chromium/chromium",headless:false,chromiumSandbox:true,timeout:25000,
    ...(tunnel?{proxy:{server:"http://127.0.0.1:"+tunnel.address().port,bypass:"<-loopback>"}}:{}),
    args:["--disable-sync","--disable-extensions","--disable-quic","--disable-background-networking",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp","--disk-cache-dir=/tmp/volatile",
      "--window-size=1340,820","--mute-audio","--disable-breakpad"],
  });
  ctx=await browser.newContext({acceptDownloads:false,serviceWorkers:"block",permissions:[],
    locale:"zh-CN",timezoneId:"Asia/Shanghai",viewport:{width:1280,height:696}});
  if(simulated)await ctx.setOffline(true);
  await ctx.routeWebSocket("**/*",ws=>ws.close());
}
const failure=(key,reason,extra={})=>({key,reason,chars:0,...extra});
async function holder(p,key,stats){
  if(mode!=="owner"||!p||desktop)return false;
  send({kind:"verify_gate",key});
  const permit=await receive();
  if(permit.op!=="offer")return false;
  // Only a human can operate an official verification page. The automation
  // does not see the remote desktop, its clipboard, QR code or its inputs.
  await p.bringToFront();
  desktop=spawn("/bin/bash",["/app/desktop.sh"],{stdio:["ignore","pipe","ignore"]});
  const ready=await Promise.race([once(desktop.stdout,"data"),once(desktop,"exit"),pause(7500).then(()=>[])]);
  if(String(ready[0]??"").trim()!=="viewer_ready")return false;
  send({kind:"owner_view",key});
  const msg=await receive();
  if(msg.op!=="checked"){
    // Only counters cross this boundary, never widget content or user input.
    send({kind:"stopped_view",key,...stats,reason:"verification",chars:0});
  }
  desktop.kill();
  await Promise.race([once(desktop,"exit"),pause(1600)]);
  desktop=undefined;
  return msg.op==="checked"&&Object.keys(msg).length===1;
}
function errorTag(error){
  if(error?.name==="TimeoutError")return "timeout";
  return new Set(["missing","identity","unverified","size","reader_disagreement","invalid_paragraphs",
    "incomplete_selection","blocked","changed","invalid_reply"]).has(error?.message)?error.message:"network";
}
async function inspect(p,source,manual=false){
  const route=classify(p.url(),source,manual);
  if(route!=="article")return {reason:route==="verify"?"verification":route==="login"?"login":"identity"};
  const signals=await p.evaluate(screenSignals);
  if(signals.gate)return {reason:phaseGate(signals.gate)??"unavailable"};
  const target=platformTarget(p.url(),"wechat_official_article",source);
  if(!target||"code" in target)return {reason:phaseGate(target?.code)??"identity"};
  const code=await p.evaluate(t=>{const n=globalThis.document.querySelector(t);
    return !!(n&&n.getClientRects().length>0);},"#js_content");
  return {reason:null,visible:code};
}
async function navigationDemo(){
  if(!simulated||tunnel)throw Error("isolation");
  const p=await ctx.newPage(),source=origin+"/s/"+"W".repeat(22);
  const inspectHop=raw=>navRule({target:raw,source,manual:true,attempts:3});
  let refused=0;
  const answer=async r=>{
    if(!inspectHop(r.request().url()).allow){refused++;return r.abort();}
    return r.fulfill({contentType:"text/html",body:'<main id="fixture">synthetic</main>'});
  };
  await p.route("**/*",answer);
  await p.goto(origin+"/mp/wappoc_appmsgcaptcha");
  await p.goto(origin+"/mp/verify?from=fixture");
  if(classify(p.url(),source,true)!=="verify"||!await p.locator("#fixture").isVisible())throw Error("transition");
  await p.goto(source+"?display=1");
  if(classify(p.url(),source,true)!=="article"||!await p.locator("#fixture").isVisible())throw Error("return");
  // A refused target ends the experiment; do not attempt another page.
  await p.goto(origin+"/s/"+"V".repeat(22)).catch(()=>{});
  if(p.isClosed()||refused!==1)throw Error("closed");
  await p.close();
}
function demoHtml(index) {
  const body="<p>在海岸线的观测点记录风速和潮位，应该使用同一套刻度，并注明采样日期，方便比较不同季节的变化。</p>".repeat(4);
  const title='<h1 id="activity-name">合成的潮汐记录</h1>';
  switch(index){
    case 0:return title+'<div id="js_content">'+body+'</div>';
    case 1:return title+'<div id="js_content">'+body+'<button>互动控件</button></div>';
    case 2:return title+'<div id="js_content" style="display:none">'+body+'</div>';
    case 3:return title+'<div class="weui-msg">环境异常，请完成安全验证</div>';
    default:return '<p>该页面不会在触发验证后打开</p>';
  }
}
async function observe(row,index,allowOwner){
  const {key,url}=row;
  const page=await ctx.newPage();
  const data={http:0,articleResponses:0,verifyResponses:0,navs:0,manual:false,painted:false,
    refusedMain:0,otherOrigin:0,otherPath:0,closedDuringView:false,postNavigation:0,
    officialSecurity:false,inApp:false,nonWeb:false,thirdParty:false,gatePage:false,
    widgetRequests:0,widgetResponses:0,widgetFailures:0,blockedResources:0};
  const result=reason=>failure(key,reason,{...data});
  let reason=null,challenge=false,operator=false;
  const freeze=r=>{
    if(!reason)reason=r;
    // A stop must not strand the human in an empty X display. Block the
    // request and retain the on-screen error until the owner disconnects.
    if(!operator&&!page.isClosed())void page.close().catch(()=>{});
  };
  page.on("dialog",d=>void d.dismiss().catch(()=>{}));
  page.on("download",d=>void d.cancel().catch(()=>{}));
  page.on("popup",q=>void q.close().catch(()=>{}));
  const guard=q=>{if(q!==page)void q.close().catch(()=>{});};
  ctx.on("page",guard);
  const routeGuard=async r=>{
    try{
      const req=r.request(),u=new URL(req.url());
      if(req.frame().page()!==page||u.protocol!=="https:"||u.username||u.password||u.port)return await r.abort();
      if(simulated)return req.url()===url&&req.resourceType()==="document"?
        await r.fulfill({contentType:"text/html; charset=utf-8",body:demoHtml(index)}):await r.abort();
      if(widgetHosts.has(u.hostname)&&
        (!allowOwner||!challenge&&!operator))return await r.abort();
      if(req.isNavigationRequest()&&req.frame()===page.mainFrame()){
        if(reason||!navRule({target:u.href,source:url,manual:operator,method:req.method(),attempts:data.navs}).allow)
          return await r.abort();
      }
      if(!operator&&req.method()!=="GET")return await r.abort();
      if(["media","eventsource","websocket"].includes(req.resourceType()))return await r.abort();
      await r.continue();
    }catch{await r.abort().catch(()=>{});}
  };
  await ctx.route("**/*",routeGuard);
  page.on("requestfailed",req=>{
    if(widgetHosts.has(new URL(req.url()).hostname))data.widgetFailures++;
    if(req.failure()?.errorText==="net::ERR_BLOCKED_BY_CLIENT")data.blockedResources++;
  });
  page.on("request",q=>{
    try{
      if(widgetHosts.has(new URL(q.url()).hostname))data.widgetRequests++;
      if(q.resourceType()!=="document"||q.frame()!==page.mainFrame())return;
      data.navs++;
      const rule=navRule({target:q.url(),source:url,manual:operator,method:q.method(),
        attempts:data.navs,priorChallenge:data.verifyResponses>0});
      const landing=rule.kind;
      if(q.method()==="POST")data.postNavigation++;
      if(!rule.allow){
        data.refusedMain++;
        const u=new URL(q.url());
        if(u.origin!==origin)data.otherOrigin++;else data.otherPath++;
        data.officialSecurity=["weixin110.qq.com","security.wechat.com","open.weixin.qq.com","t.captcha.qq.com"].includes(u.hostname);
        data.inApp=u.protocol==="weixin:";
        data.nonWeb=!["https:","http:"].includes(u.protocol);
        data.thirdParty=u.origin!==origin&&!data.officialSecurity&&!data.nonWeb;
        data.gatePage=/verify|safe|captcha|auth|verification/iu.test(u.pathname);
        freeze(rule.reason);return;
      }
      if(landing==="verify"){
        challenge=true;
        if(!allowOwner||!operator&&data.verifyResponses>0)freeze("verification");
      } else if(landing!=="article")freeze(landing==="login"?"login":"unexpected_navigation");
      if(data.navs>8)freeze("verification");
    }catch{/* disposed */}
  });
  page.on("response",r=>{
    try{
      if(widgetHosts.has(new URL(r.url()).hostname))data.widgetResponses++;
      if(r.request().resourceType()!=="document"||r.frame()!==page.mainFrame())return;
      const kind=classify(r.url(),url,operator);
      data.http=r.status();
      if(kind==="verify")data.verifyResponses++;
      if(kind==="article")data.articleResponses++;
      const refused=phaseGate(null,data.http);
      if(refused)freeze(refused);
      if(kind==="article"&&data.http>=300&&data.http<400){
        const loc=r.headers().location;
        if(loc&&classify(new URL(loc,url).href,url)==="verify"){
          challenge=true;
          if(!allowOwner)freeze("verification");
        }
      }
    }catch{/* disposed */}
  });
  try{
    await page.goto(url,{waitUntil:"domcontentloaded",timeout:27000});
    if(reason)return result(reason);
    if(!challenge)await pause(1300);
    if(reason)return result(reason);
    let preview=await inspect(page,url);
    if(preview.reason==="verification"||challenge){
      if(!allowOwner||preview.reason!=="verification")return result("verification");
      operator=true;data.manual=true;
      const done=await holder(page,key,data);
      data.closedDuringView=page.isClosed();
      if(!done)return result(terminal(reason)?reason:"verification");
      operator=false;
      if(reason)return result(reason);
      preview=await inspect(page,url,true);
    }
    if(preview.reason)return result(preview.reason);
    const actual=page.url();
    if(data.http!==200||classify(actual,url,data.manual)!=="article")return result("identity");
    // Observations can settle late. Wait only on an open, same-document
    // article, never on a denial, a challenge or a login requirement.
    for(let step=0;!preview.visible&&step<3;step++){
      await pause(1250);preview=await inspect(page,url,data.manual);
      if(preview.reason)return result(preview.reason);
    }
    if(!preview.visible)return result("missing");
    data.painted=true;
    const reader={platformTarget,readPlatformPage};
    const first=await readWeChatEvidence(page,actual,reader);
    await pause(1400);
    const second=await readWeChatEvidence(page,actual,reader);
    const proof=inspectPair(first,second);
    if(reason||await inspect(page,url,data.manual).then(v=>v.reason!==null))return result(reason??"changed");
    send({kind:"decide",key,lines:proof.lines});
    const decision=await receive();
    if(!Array.isArray(decision.take)||decision.take.length!==proof.lines.length||
       decision.take.some((v,i)=>v!==i))return result("selection_rejected");
    const report=publicProof({key,chars:proof.chars,paragraphs:first.paragraphs,controls:proof.controls,
      coverage:proof.lines.length,selected:decision.take.length,confirmed:first.agrees&&second.agrees,
      paint:first.paintMatches&&second.paintMatches,status:data.http,route:classify(page.url(),url,data.manual),gate:reason,
      identity:page.url()===actual&&proof.matched,stable:proof.stable,complete:proof.lines.reduce((a,b)=>a+b,0)===proof.chars});
    return {...data,...report};
  } catch(e) {return result(reason??(challenge&&!data.manual?"verification":errorTag(e)));}
  finally{
    ctx.off("page",guard);
    // A wedged renderer must not prevent acknowledgement of the gate.
    await Promise.race([(async()=>{
      await ctx.unroute("**/*",routeGuard).catch(()=>{});
      await page.close().catch(()=>{});
    })(),pause(3000)]);
  }
}

async function run(){
  await setup();if(simulated)await navigationDemo();send({kind:"standby"});
  const job=await receive();
  const source=validateSample(job.articles);
  const sequence=simulated?source:[source[4],...source.slice(0,4)];
  for(const [n,row] of sequence.entries()){
    if(n)await pause(simulated?120:6200);
    if(!simulated){
      send({kind:"before",key:row.key});
      if((await receive()).op!=="visit")throw Error("authority");
    }
    const out=await observe(row,n,mode==="owner"&&n===0);
    send({kind:"case",...out});
    if(terminal(out.reason)||out.manual&&out.reason!=="body")break;
  }
  send({kind:"done"});
}
run().catch(e=>{
  if(simulated)console.error("offline",String(e.message).slice(0,220));
  send({kind:"halt"});process.exitCode=2;
}).finally(async()=>{
  desktop?.kill();await browser?.close().catch(()=>{});tunnel?.close();
  process.stdin.destroy();
});
