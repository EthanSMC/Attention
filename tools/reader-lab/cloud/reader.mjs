import net from "node:net";
import readline from "node:readline";
import {createRequire} from "node:module";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {setTimeout as pause} from "node:timers/promises";
import {clearTimeout,setTimeout} from "node:timers";
import {inspect,targets,readTarget,classifyAddress} from "./surface.mjs";
import {normalize,officialNoteId} from "../acquisition/capture.mjs";
import {visibleNoteRegion} from "../acquisition/private-client.mjs";
import {sourceJob,presentation,publicTitle} from "./presentation.mjs";
import {networkInterfaces} from "node:os";
const requireCore=createRequire("/app/reader.cjs");
const {chromium}=requireCore("playwright-core");
const front="https://www.xiaohongshu.com/explore";
const input=readline.createInterface({input:process.stdin,terminal:false,crlfDelay:Infinity})[Symbol.asyncIterator]();
const emit=value=>process.stdout.write(value+"\n");
const response=value=>emit(JSON.stringify(value));
const mode=process.argv[2];
const sessionMode=["session","authorize","rehearsal","seed-test","recover-test","batch-test","production","card-test"].includes(mode);
const cardMode=mode==="production"||mode==="card-test";
const state={entries:null,loginView:false,limited:new Set(sessionMode?["wx"]:[]),reads:new Map(),attempts:new Map()};
let browser,agent,wx,xhs,home,desktop,lean=mode==="session"||cardMode;
const cleanStatus=new Set(["missing","unverified","unstable","identity","blocked","size","reader_disagreement",
 "unverified_note","ambiguous_caption","possibly_truncated","no_prose","current_gate","source_changed","invalid_paragraphs",
 "unknown_site","not_logged_in","no_match","duplicate_match","safety_stop","not_authorized","verification","login_required"]);
function fail(error){
  if(cleanStatus.has(error.message))return error.message;
  const code=String(error?.message??"").match(/net::(ERR_[A-Z_]+)/)?.[1];
  if(code)return ["ERR_CONNECTION_TIMED_OUT","ERR_TIMED_OUT","ERR_CONNECTION_CLOSED","ERR_ABORTED","ERR_SSL_PROTOCOL_ERROR","ERR_CONNECTION_RESET","ERR_TUNNEL_CONNECTION_FAILED","ERR_PROXY_CONNECTION_FAILED","ERR_CERT_AUTHORITY_INVALID"].includes(code)?code:"transport_error";
  return error?.name==="TimeoutError"?"timeout":"reader_error";
}

async function start(){
  if(process.getuid()===0||Object.keys(networkInterfaces()).some(k=>k!=="lo"))throw Error("isolation");
  agent=net.createServer(socket=>{
    const peer=net.createConnection("/relay/connect.sock");
    const release=()=>{socket.destroy();peer.destroy();};
    peer.on("error",release);socket.on("error",release);
    peer.on("close",()=>socket.destroy());socket.on("close",()=>peer.destroy());
    socket.pipe(peer);peer.pipe(socket);
  });
  await new Promise((resolve,reject)=>{agent.once("error",reject);agent.listen(0,"127.0.0.1",resolve);});
  const launch={
    executablePath:"/opt/browser/lib/chromium/chromium",headless:false,chromiumSandbox:true,
    proxy:{server:"http://127.0.0.1:"+agent.address().port,bypass:"<-loopback>"},
    args:["--window-size=1340,820","--disable-background-networking","--disable-sync","--disable-extensions","--disable-quic",
      "--disk-cache-dir=/tmp/volatile-cache","--disk-cache-size=8388608","--media-cache-size=1048576",
      "--mute-audio","--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],timeout:25000
  };
  const options={acceptDownloads:false,permissions:[],serviceWorkers:"block",locale:"zh-CN",
    timezoneId:"Asia/Shanghai",viewport:{width:1280,height:690}};
  if(sessionMode) {
    // Only the sign-in browser can update its dedicated profile. Reading
    // jobs use private ephemeral writes. No session export or cookie APIs.
    xhs=await chromium.launchPersistentContext("/session",{...launch,...options});
    browser=xhs;
    home=xhs.pages()[0]??await xhs.newPage();
  }else{
    browser=await chromium.launch(launch);
    wx=await browser.newContext(options);
    xhs=await browser.newContext(options);
  }
  for(const ctx of [wx,xhs].filter(Boolean)){
    const guard=page=>{
      page.on("dialog",dialog=>void dialog.dismiss().catch(()=>{}));
      page.on("download",d=>void d.cancel().catch(()=>{}));
      page.on("popup",p=>void p.close().catch(()=>{}));
      page.setDefaultTimeout(6000);
    };
    for(const page of ctx.pages())guard(page);
    ctx.on("page",guard);
  }
  // Body extraction is textual. Do not decode the feed's images or video.
  // Restore the unmodified official login UI during the owner's action.
  await xhs.route("**/*",route=>{
    const type=route.request().resourceType();
    if(type==="media"||lean&&["image","font"].includes(type))return route.abort("blockedbyclient");
    return route.continue();
  });
  emit("STARTED");
}
const hard=g=>["verification","restricted"].includes(g);
const stopOnGate=(site,info)=>{if(hard(info.gate))state.limited.add(site);};
function countFor(key,max) {
  const count=state.attempts.get(key)??0;
  if(count>=max)throw Error("safety_stop");
  state.attempts.set(key,count+1);
}
async function get(page,url,entry){
  if(![front,entry?.url].includes(url))throw Error("not_authorized");
  const r=await page.goto(url,{waitUntil:"domcontentloaded",timeout:25000});
  await pause(1700);
  const info=await inspect(page);
  const http=r?.status()??0;
  if(http===429||http===403)info.gate="restricted";
  if(http>=400&&!info.gate)info.gate="http_error";
  return {info,http};
}
async function materialize(entry,evidence) {
  if(cardMode&&!evidence.complete&&evidence.matched&&evidence.crossChecked&&
     ["media_only","tags_only"].includes(evidence.status)){
    return {status:"media",card:presentation(entry.title,[],evidence.topicLabels,"media")};
  }
  if(!evidence.complete||!evidence.rows?.length)return {status:evidence.status,matched:!!evidence.matched,
      tags:evidence.tags??0,chars:0,media:!!evidence.info?.media,crossChecked:!!evidence.crossChecked};
  const signal={key:entry.key,site:entry.site,tags:evidence.tags,lines:evidence.metrics};
  emit("SELECT "+JSON.stringify(signal));
  const line=await input.next();
  const answer=JSON.parse(line.value??"{}");
  const rows=evidence.rows,take=answer.take;
  if(!Array.isArray(take)||take.length!==rows.length||take.some((j,i)=>j!==i))return {status:"selection_rejected",chars:0};
  const body=normalize(take.map(n=>rows[n]).join("\n"));
  const chars=[...body].length;
  if(!chars||chars!==signal.lines.reduce((a,b)=>a+b,0)||!/\p{L}/u.test(body))
    return {status:"evidence_mismatch",chars:0};
  if(cardMode){
    if(!evidence.crossChecked||!evidence.matched)return {status:"unconfirmed_region"};
    return {status:"ready",card:presentation(entry.title,take.map(i=>rows[i]),evidence.topicLabels)};
  }
  return {status:"body_ready",matched:true,stable:true,chars,han:(body.match(/\p{Script=Han}/gu)??[]).length,
    selected:take.length,tags:signal.tags,media:!!evidence.info.media,
    crossChecked:!!evidence.crossChecked,onlyTopicLinks:evidence.onlyTopicLinks,
    regionUnits:evidence.regionUnits,topicUnits:evidence.topicUnits,
    lineUnits:signal.lines.length<=60?signal.lines:undefined};
}
async function direct(entry){
  if(!entry)throw Error("not_authorized");
  if(sessionMode)return {key:entry.key,status:"public_worker_only",chars:0};
  if(state.limited.has(entry.site))return {key:entry.key,status:"paused_origin",chars:0};
  countFor("open-"+entry.key,1);
  const page=await (entry.site==="wx"?wx:xhs).newPage();
  const result={key:entry.key,method:"direct",chars:0,trail:[]};
  page.on("response",r=>{
    try{
      if(r.request().resourceType()==="document"&&r.frame()===page.mainFrame()&&result.trail.length<8){
        const route=classifyAddress(r.url());
        result.trail.push([r.status(),route]);
        // A verification page can redirect itself repeatedly even without a
        // click. End the navigation on the first such response.
        if(route==="verification"||r.status()===429){
          result.halt=route==="verification"?"verification":"restricted";
          state.limited.add(entry.site);void page.close().catch(()=>{});
        }
      }
    }catch{/* navigation has already ended */}
  });
  try{
    const {info,http}=await get(page,entry.url,entry);
    stopOnGate(entry.site,info);
    Object.assign(result,{http,route:info.route,gate:info.gate,visible:info.visible,article:info.article,
      loginUI:info.loginUI,search:info.search});
    if(info.gate)return {...result,status:info.gate};
    if(entry.site==="xhs"&&!entry.identity)return {...result,status:"no_verified_identity"};
    const observed=await readTarget(page,entry);
    return {...result,...await materialize(entry,observed)};
  }catch(e){return {...result,status:result.halt??fail(e)};}
  finally {await page.close().catch(()=>{});}
}

async function landing(){
  if(state.limited.has("xhs"))return {gate:"restricted",route:"paused"};
  if(!home||home.isClosed())home=await xhs.newPage();
  if(home.url()==="about:blank"){
    const opened=await get(home,front);
    if(opened.info.gate){stopOnGate("xhs",opened.info);return opened.info;}
  }
  const info=await inspect(home);stopOnGate("xhs",info);
  return info;
}
async function login(fresh=false){
  if(mode!=="authorize")return {status:"owner_step_required"};
  lean=false;
  if(fresh&&home&&!home.isClosed()&&home.url()!=="about:blank"){
    const present=await inspect(home);
    if(hard(present.gate)||state.limited.has("xhs"))return {status:"restricted"};
    if(present.route!=="home"||(!present.loginUI&&!present.signInButton))return {status:"already_open"};
    countFor("owner_refresh",6);
    await home.goto("about:blank");state.loginView=false;
  }
  const info=await landing();
  if(hard(info.gate)||info.route!=="home")return {status:"not_available",info};
  if(!info.loginUI&&info.signInButton&&!info.account)await pause(1600);
  const pending=await inspect(home);
  if(!pending.loginUI&&pending.signInButton&&!pending.account&&!pending.gate){
    const button=home.getByRole("button",{name:"登录",exact:true}).filter({visible:true});
    if(await button.count()===1){
      await button.click({timeout:6000});await pause(1300);
    }
  }
  const visible=await inspect(home);stopOnGate("xhs",visible);
  state.loginView=visible.route==="home"&&visible.loginUI===true&&!hard(visible.gate);
  return {status:state.loginView?"owner_login":visible.account?"authorized":visible.gate??"public_view",info:visible};
}
// Only the owner's standard VNC client interacts with the publisher's login
// controls. No credential forwarding, screen or input data in this process.
async function openDesktop(){
  if(mode!=="authorize")return {status:"not_available"};
  if(desktop&&desktop.exitCode===null)return {status:"already_active"};
  const check=await login();
  if(!state.loginView||check.info?.route!=="home"||!check.info?.loginUI)return {status:"not_available",info:check.info};
  await home.bringToFront();
  const child=spawn("/bin/bash",["/app/desktop.sh"],{stdio:["ignore","pipe","ignore"]});
  desktop=child;
  const release=setTimeout(()=>{if(desktop===child)child.kill();},900000);
  child.once("exit",()=>{clearTimeout(release);if(desktop===child)desktop=null;});
  const first=await Promise.race([once(child.stdout,"data"),once(child,"exit")]);
  return {status:String(first[0]).trim()==="viewer_ready"?"viewer_ready":"viewer_error"};
}
async function closeDesktop(){
  if(desktop&&desktop.exitCode===null){
    const p=desktop;
    const ended=once(p,"exit");
    p.kill();await Promise.race([ended,pause(2000)]);
  }
  return {status:desktop?"closing":"detached"};
}

async function search(entry) {
  if(!entry||entry.site!=="xhs")throw Error("not_authorized");
  const result={method:"official",key:entry.key,chars:0};
  if(!entry.identity||(!entry.title&&!cardMode))return {...result,status:"no_verified_identity"};
  if(state.limited.has("xhs"))return {...result,status:"paused_origin"};
  if(state.reads.has(entry.identity))return {...state.reads.get(entry.identity),key:entry.key,alias:true};
  lean=true;
  let stage="entry";
  try{
    countFor("search-"+entry.identity,3);
    let info=await landing();
    const page=home;
    if(info.gate)return {...result,status:info.gate};
    if(info.route==="note"){
      await page.goBack({waitUntil:"domcontentloaded",timeout:10000});
      await pause(850);info=await inspect(page);stopOnGate("xhs",info);
    }
    if(!info.gate&&info.route!=="results"&&info.route!=="home")return {...result,status:"unexpected_route"};
    if(info.gate||!info.search)return {...result,status:info.gate??"no_search"};
    if(xhs.pages().length!==1)return {...result,status:"more_than_one_page"};
    stage="query";
    const box=page.locator("input#search-input,input.search-input,input[placeholder*='搜索']").filter({visible:true});
    if(await box.count()!==1)return {...result,status:"search_ambiguous"};
    const query=entry.lookup||entry.title;
    await box.fill(query,{timeout:5000});
    if(await box.inputValue()!==query||!["home","results"].includes(classifyAddress(page.url())))throw Error("source_changed");
    await box.press("Enter");
    stage="results";
    const anchors=page.locator('a[href*="/'+entry.identity+'"]');
    for(let i=0;i<6;i++){
      await pause(i?1150:1900);
      info=await inspect(page);stopOnGate("xhs",info);
      if(info.gate||info.route==="results"&&await anchors.count()>0)break;
    }
    if(info.gate||info.route!=="results")return {...result,status:info.gate??"no_search_results",route:info.route};
    result.idLinks=await anchors.count();
    const matched=[];
    for(const link of await anchors.all()){
      if(!await link.isVisible())continue;
      const ok=await link.evaluate((a,id)=>{
        const u=new URL(a.href);
        return u.protocol==="https:"&&!u.username&&!u.password&&!u.port&&
          ["www.xiaohongshu.com","xiaohongshu.com"].includes(u.hostname)&&
          /^\/(?:explore|search_result|discovery\/item)\/[a-f0-9]{24}\/?$/.test(u.pathname)&&
          u.pathname.split("/").filter(Boolean).at(-1)===id;
      },entry.identity);
      if(ok){
        const title=publicTitle(await link.innerText(),entry.identity);
        if(title&&(!entry.title||normalize(title)===normalize(entry.title)))matched.push({link,title});
      }
    }
    result.matches=matched.length;
    if(matched.length!==1)return {...result,status:matched.length?"duplicate_match":"no_match"};
    const {link:card,title}=matched[0];
    if(!entry.title)entry={...entry,title};
    if(officialNoteId(await card.evaluate(a=>a.origin+a.pathname))!==entry.identity||
      normalize(await card.innerText())!==normalize(entry.title))throw Error("source_changed");
    stage="opening";
    await card.click({timeout:5500});
    for(let i=0;i<6;i++){
      await pause(i?1000:1600);
      info=await inspect(page);stopOnGate("xhs",info);
      if(info.gate||info.route==="note"&&info.article)break;
    }
    if(info.gate)return {...result,status:info.gate};
    if(officialNoteId(page.url())!==entry.identity)return {...result,status:"identity_mismatch"};
    stage="author";
    result.article=!!info.article;
    result.media=!!info.media;
    const captured=await materialize(entry,await readTarget(page,entry));
    const out={...result,...captured};
    if(["body_ready","media_only","tags_only","no_prose"].includes(captured.status)&&captured.matched&&captured.crossChecked)
      state.reads.set(entry.identity,out);
    return out;
  }catch(e){return {...result,status:fail(e),stage};}
}

async function productionRead(raw){
  const entry=sourceJob(raw);
  let info=await landing();
  for(let attempt=0;attempt<4&&!info.account&&!info.gate;attempt++){
    await pause(1000);
    info=await inspect(home);
  }
  if(info.gate||!info.account||info.signInButton)return {status:info.gate??"login_required"};
  if(!entry.title||entry.url!==raw.canonical){
    const opened=await get(home,entry.url,entry);
    const gate=opened.info.gate;
    if(gate&&!["app_only","unavailable"].includes(gate))return {status:gate};
    if(officialNoteId(home.url())===entry.identity&&!gate&&opened.info.article){
      const region=await home.evaluate(visibleNoteRegion);
      const title=publicTitle(region?.heading,entry.identity);
      if(!title)return {status:"unresolved"};
      const actual={...entry,title};
      return materialize(actual,await readTarget(home,actual));
    }
    if(opened.info.route==="note"&&officialNoteId(home.url())!==entry.identity)return {status:"identity_mismatch"};
    if(!["note","error_page","home"].includes(opened.info.route))return {status:"unresolved"};
    await home.goto("about:blank");
  }
  return search(entry);
}

// Exercise the identical single-task protocol in a synthetic, offline
// profile. The launcher doesn't even create an outbound relay for this case.
async function offlineCard(){
  await xhs.setOffline(true);
  await xhs.route("**/*",route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin!==new URL(front).origin||req.resourceType()!=="document")return route.abort();
    const form='<nav><a>我的</a></nav><form action="/search_result"><input id="search-input" name="keyword" placeholder="搜索"></form>';
    let html="";
    const title="合成测试文章";
    if(u.pathname==="/search_result"&&u.searchParams.get("keyword")===title)
      html='<a href="/search_result/'+"b".repeat(24)+'">'+title+'</a><a href="/search_result/'+"a".repeat(24)+'">'+title+'</a>';
    const id=officialNoteId(req.url());
    if(id==="c".repeat(24))html='<aside class="verify-mask">请完成安全验证</aside>';
    else if(id==="e".repeat(24))html='<div class="login-mask">扫码登录</div>';
    else if(id){
      const lead=id==="d".repeat(24)?"":"春季栽培时，清晨测量土壤湿度。<br>在地表覆盖一层树叶，能减少水分蒸发。<br>晴天也要观察幼苗的叶片。";
      html='<section class="note-content"><div id="detail-title">'+title+'</div><div id="detail-desc">'+
        lead+'<a class="tag">#种植</a></div></section><p>这是不应采集的评论</p>';
    }
    return route.fulfill({contentType:"text/html; charset=utf-8",body:form+html});
  });
}

async function rehearse(){
  // Entirely offline. Exercise the same single-page transitions and DOM
  // reader without requesting a real document or saving a user's history.
  await xhs.setOffline(true);lean=true;
  const one="123456789012345678901234";
  const base="https://www.xiaohongshu.com";
  const title="合成测试文章";
  let current=0,requests=0;
  await xhs.route("**/*",async route=>{
    const u=new URL(route.request().url());
    if(u.origin!==base||route.request().resourceType()!=="document")return route.abort();
    requests++;
    const input='<form action="/search_result"><input id="search-input" name="keyword" placeholder="搜索"></form>';
    const body=u.pathname==="/search_result/"+one?
      '<section class="note-content"><div id="detail-title">'+title+'</div><div id="detail-desc">'+
      '<span>公开合成段落<br>第二行</span><a class="tag">#话题</a><span>第三行</span></div></section>':
      (u.pathname==="/search_result"?Array.from({length:130},(_,i)=>i===4?
        '<a href="/search_result/'+one+'">'+title+'</a>':
        '<article><span>其他标题</span><p>'+'重复展示区域'.repeat(28)+'</p></article>').join(""):"");
    return route.fulfill({status:200,contentType:"text/html; charset=utf-8",body:input+body});
  });
  await home.goto(front);
  for(let i=0;i<7;i++){
    if(i>0)await home.goBack();
    const q=home.locator("#search-input");
    await q.fill(title);
    await Promise.all([home.waitForURL(/\/search_result\?/),q.press("Enter")]);
    await home.locator('a[href*="'+one+'"]').click();
    const ev=await readTarget(home,{site:"xhs",identity:one,title});
    if(!ev.complete||ev.metrics?.length!==3||ev.tags!==1||xhs.pages().length!==1)throw Error("bad_rehearsal");
    current++;
  }
  response({status:"offline_rehearsal",pages:current,requests,single:xhs.pages().length===1});
}
async function storageTest(){
  // This synthetic origin is local to the unreachable test page. It only
  // writes a display preference. No user's browser data is accessed.
  await xhs.setOffline(true);
  await xhs.route("**/*",r=>r.request().url()==="https://preferences.invalid/"?
    r.fulfill({contentType:"text/html",body:'<p id="use"></p><script>'+
      'document.querySelector("#use").textContent=localStorage.getItem("demo-font")||"default";'+
      'localStorage.setItem("demo-font","'+(mode==="seed-test"?"large":"small")+'");</script>'}):r.abort());
  await home.goto("https://preferences.invalid/");
  const old=await home.locator("#use").innerText();
  if(old!==(mode==="seed-test"?"default":"large"))throw Error("profile_persistence");
  response({status:"synthetic_preference_ok",mode});
}
async function batchTest(){
  const patterns=[
    {site:"xhs",key:"A06",identity:"a".repeat(24),title:"合成内容测试甲"},
    {site:"xhs",key:"A07",identity:"b".repeat(24),title:"合成内容测试乙"},
    {site:"xhs",key:"B06",identity:"c".repeat(24),title:"合成图片测试"},
    {site:"xhs",key:"A05",identity:"d".repeat(24),title:"合成标签测试"}
  ];
  let requests=0;
  await xhs.setOffline(true);
  await xhs.route("**/*",route=>{
    const req=route.request();
    const u=new URL(req.url());
    if(u.origin!==new URL(front).origin||req.resourceType()!=="document")return route.abort();
    requests++;
    const form='<form action="/search_result"><input id="search-input" name="keyword" placeholder="搜索"></form>';
    let html="";
    const query=patterns.find(p=>p.title===u.searchParams.get("keyword"));
    const sample=patterns.find(p=>p.identity===officialNoteId(req.url()));
    if(query)html='<a href="/search_result/0123456789abcdef01234567">'+query.title+'</a>'+
      '<a href="/search_result/'+query.identity+'">'+query.title+'</a>';
    else if(sample){
      const lead=sample.key==="A06"?"第一段<br>保留第二段":sample.key==="A07"?"短句":"";
      html='<section class="note-content"><div id="detail-title">'+sample.title+'</div><div id="detail-desc">'+
        lead+'<a class="tag">#独立话题</a></div></section>';
    }
    return route.fulfill({contentType:"text/html; charset=utf-8",body:form+html});
  });
  await home.goto(front);
  const results=[];
  for(const item of [...patterns,{...patterns[3],key:"B07"},{site:"xhs",identity:"",key:"B05",title:""}]){
    results.push(await search(item));
  }
  const status=results.map(x=>x.status);
  const ok=["body_ready","body_ready","tags_only","tags_only","tags_only","no_verified_identity"];
  const passed=status.join(",")===ok.join(",")&&results[4].alias&&results.slice(0,5).every(x=>x.crossChecked);
  response({status:"batch_rehearsal",passed:!!passed,requests,results});
  if(!passed)process.exitCode=1;
}
async function run(){
  await start();
  if(cardMode){
    // One leased task only. Never accept a login or browser-control verb.
    try{
      if(mode==="card-test")await offlineCard();
      const line=await input.next();
      const raw=JSON.parse(line.value??"{}");
      const r=await productionRead(raw);
      response(r.card??{state:r.status||"unresolved"});
    }catch(e){response({state:fail(e)});}
    return;
  }
  if(mode==="rehearsal")return rehearse();
  if(mode==="batch-test")return batchTest();
  if(mode==="seed-test"||mode==="recover-test")return storageTest();
  for(;;){
    const inputLine=await input.next();if(inputLine.done)break;
    let op;
    try{
      const request=JSON.parse(inputLine.value);op=request.op;
      if(mode==="authorize"&&!["login","check","renew","desktop","detach","status"].includes(op))
        response({status:"authorization_only"});
      else if(op==="confirm"&&!state.entries){
        state.entries=targets(request.entries);
        response({status:"bound",n:state.entries.size});
      }else if(op==="status"){
        response({status:"ready",size:state.entries?.size??0,paused:[...state.limited],uniqueChecked:state.reads.size});
      }else if(!state.entries&&mode!=="authorize")response({status:"unbound"});
      else if(op==="direct"&&!desktop)response(await direct(state.entries.get(request.key)));
      else if(op==="login"||op==="renew")response(await login(op==="renew"));
      else if(op==="check")response({status:"check",info:await landing()});
      else if(op==="desktop")response(await openDesktop());
      else if(op==="detach")response(await closeDesktop());
      else if(desktop)response({status:"await_owner"});
      else if(op==="search"){
        const row=await search(state.entries.get(request.key));
        emit("STEP "+JSON.stringify(row));response(row);
      }
      else if(op==="batch"){
        const items=[];
        state.reads.clear();
        for(const k of ["A06","A07","B06","A05","B07","B05"]){
          if(items.length)await pause(5300);
          const row=await search(state.entries.get(k));items.push(row);
          emit("STEP "+JSON.stringify(row));
          if(["verification","restricted","paused_origin","login_required","current_gate"].includes(row.status))break;
        }
        // Keep the authenticated profile, not a feed or article, in the
        // waiting browser. No automatic activity after a job finishes.
        if(home&&!home.isClosed()&&!state.limited.has("xhs")&&items.every(r=>r.status!=="login_required"))
          await home.goto("about:blank",{timeout:5000}).catch(()=>{});
        response({status:"batch",items});
      }else response({status:"ignored"});
    }catch(e){response({status:fail(e)});}
  }
}
run().catch(()=>response({status:"startup_error"})).finally(async()=>{
  await browser?.close().catch(()=>{});agent?.close();process.exitCode=0;
});
