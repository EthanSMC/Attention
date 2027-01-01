import {normalize,noteEnvelope,officialNoteId,inspectPair,readWeChatEvidence} from "../acquisition/capture.mjs";
import {readVisibleNote} from "../acquisition/private-client.mjs";
import {readPlatformPage} from "../../../packages/content-reader/src/platform-dom.ts";
import {platformTarget} from "../../../packages/content-reader/src/platform-target.ts";
import {setTimeout as pause} from "node:timers/promises";

export function targets(values) {
  if(!Array.isArray(values)||values.length!==11)throw Error("invalid_batch");
  const seen=new Set(),result=new Map();
  for(const v of values){
    if(!v||!/^([AB]0[1-8])$/u.test(v.key)||result.has(v.key)||typeof v.url!=="string"||
       typeof v.title!=="string"||typeof v.identity!=="string"||v.title.length>160||v.url.length>2100)
      throw Error("invalid_entry");
    const {url,site,key,title,identity}=v;
    const u=new URL(url);
    if(u.protocol!=="https:"||u.username||u.password||u.port||u.hash||seen.has(u.href))throw Error("scope");
    if(site==="wx"){
      if(!["A01","A02","A03","A04","B08"].includes(key)||title||identity||u.hostname!=="mp.weixin.qq.com"||
          !/^\/s\/[A-Za-z0-9_-]{20,40}$/u.test(u.pathname)||u.search)throw Error("wx_scope");
    }else if(site==="xhs"){
      if(!["A05","A06","A07","B05","B06","B07"].includes(key))throw Error("xhs_scope");
      if(key!=="B05"&&(!/^[a-f0-9]{24}$/u.test(identity)||!title.trim()))throw Error("note_identity");
      if(key==="B05"&&(identity||title))throw Error("unbound_note");
      if(key[0]==="A"){
        if(officialNoteId(url)!==identity||[...u.searchParams.keys()].some(k=>!["xsec_token","xsec_source"].includes(k)))throw Error("xhs_origin");
      }else if(u.hostname!=="xhslink.cn"||!/^\/[a-zA-Z0-9]{1,3}\/[a-zA-Z0-9_-]{6,36}$/u.test(u.pathname)||u.search)
        throw Error("short_link");
    }else throw Error("invalid_site");
    seen.add(u.href);result.set(key,Object.freeze({url,site,key,title,identity}));
  }
  if(result.get("A05").identity!==result.get("B07").identity||result.get("A05").title!==result.get("B07").title)
    throw Error("alias_mismatch");
  return result;
}

export function classifyAddress(raw) {
  const u=new URL(raw);
  if(u.protocol!=="https:"||u.username||u.password||u.port)return "other";
  if(u.hostname==="mp.weixin.qq.com")return u.pathname.startsWith("/mp/wappoc_appmsgcaptcha")?"verification":/^\/s\//.test(u.pathname)?"article":"other";
  if(["xhslink.cn","xhslink.com"].includes(u.hostname))return "short";
  if(!["www.xiaohongshu.com","xiaohongshu.com"].includes(u.hostname))return "other";
  if(officialNoteId(raw))return "note";
  if(/^\/(?:404|error)/u.test(u.pathname))return "error_page";
  if(/^\/(?:login|website-login)/u.test(u.pathname))return "login";
  if(/^\/(?:verify|verification|captcha)/u.test(u.pathname))return "verification";
  if(/^\/search_result\/?$/u.test(u.pathname))return "results";
  if(u.pathname==="/"||/^\/explore\/?$/u.test(u.pathname))return "home";
  return "other";
}
// Rendered text and visible UI controls only. Return a fixed vocabulary.
export function screenSignals(doc=globalThis.document){
  const isVisible=e=>{
    if(!e||!e.getClientRects().length)return false;
    for(let n=e;n;n=n.parentElement){
      let t=doc.defaultView.getComputedStyle(n);
      if(n.hidden||n.getAttribute("aria-hidden")==="true"||t.display==="none"||t.visibility!=="visible"||Number(t.opacity)===0)return false;
    }
    return true;
  };
  const find=q=>Array.from(doc.querySelectorAll(q)).filter(isVisible);
  const has=q=>!!find(q).length;
  const t=doc.body?.innerText??"";
  const article=has("#js_content,.note-content #detail-desc,.note-content .desc,.note-detail .note-desc");
  const popup=find(".login-modal,.login-container,.login-mask,.login-wrapper,.captcha-container,.verify-mask,.weui-msg,.error-wrapper,.error-msg,[role=alert],.paywall,.login-dialog").map(e=>e.innerText).join(" ");
  const restricted=find(".note-detail-mask .permission,.note-content .visibility,.note-detail-mask .private-tag,.note-detail-mask .author-wrapper,.note-detail-mask .bottom-container")
    .some(e=>/仅自己可见|仅对.*可见|仅好友|粉丝可见|禁止分享|私密笔记|付费内容/.test(e.innerText));
  const status=(article||t.length>2000)?popup:t+" "+popup;
  const login=has(".login-modal,.login-container,.login-mask,.login-wrapper,.login-dialog,.login-modal-wrapper")||
    /手机号登录|扫码登录|请先登录|登录后(?:查看|阅读|继续)|登录即可|登录后推荐/.test(status);
  let gate=null;
  if(has(".captcha-container,.verify-mask,iframe[src*=captcha],.geetest_panel,#js_verify")||
      /人机验证|环境异常|请完成.{0,6}验证|安全验证|验证后继续|滑动.{0,8}验证|拖动滑块|请在微信客户端打开/.test(status))gate="verification";
  else if(/当前网络环境异常|网络存在风险|访问过于频繁|请求过于频繁|操作过于频繁|访问频繁|网络环境存在风险|访问受限|请求异常|网络异常，请/.test(status))gate="restricted";
  else if(/笔记已删除|该内容已被发布者删除|此内容因违规无法查看/.test(status))gate="gone";
  else if(/当前笔记暂时无法浏览|打开小红书(?:App|APP|客户端)(?:扫码)?查看|扫码查看笔记/.test(status))gate="app_only";
  else if(restricted||has(".paywall")||/该笔记仅作者可见|内容仅自己可见|仅对粉丝可见|私密笔记/.test(status))gate="restricted";
  else if(login)gate="login_required";
  else if(/页面不存在|笔记不存在|页面走丢|内容已失效|该笔记无法查看/.test(status))gate="unavailable";
  const account=find("a,button,[role=button],.user.side-bar-component,.side-bar .channel").some(x=>["我的","我"].includes(x.innerText?.trim())&&!!x.closest("nav,.side-bar,.reds-sticky,.side-bar-container,header"));
  return {gate,article,search:has('input#search-input,input.search-input,input[placeholder*="搜索"]'),
    signInButton:find("button,.login-btn,[role=button]").some(x=>x.innerText?.trim()==="登录"),
    account:!!account&&!login,loginUI:login,qr:login&&has(".qrcode, .login-qrcode, .qr-code, .qrcode-img, .qrcode-container, .login-container canvas, .login-container img"),
    visible:t.trim().length>0,media:has("#noteContainer video,.note-detail-mask video,.note-detail-mask .swiper img,#noteContainer .swiper img,.note-detail-mask .swiper-slide img"),
    kind:t.trim().length===0?"empty":article?"article":"ui"};
}
export async function inspect(page) {
  let route="other";
  try{route=classifyAddress(page.url());}catch{return {route,gate:"navigation_error"};}
  if(route==="verification")return {route,gate:"verification"};
  if(route==="other")return {route,gate:"other_page"};
  const sig=await page.evaluate(screenSignals);
  if(!sig.gate && route==="login")sig.gate="login_required";
  if(!sig.gate && route==="error_page")sig.gate="unavailable";
  return {...sig,route};
}

// Cross-check the author region with browser-painted text, independent of
// the node walker. Only signed-in, visible captions are consulted. No
// article text or URLs may leave the local validation process.
export function noteCrossCheck(doc=globalThis.document) {
  const visible=el=>{
    if(!el.getClientRects().length)return false;
    for(let p=el;p;p=p.parentElement){
      const cs=doc.defaultView.getComputedStyle(p);
      if(p.hidden||p.getAttribute("aria-hidden")==="true"||cs.display==="none"||
          cs.visibility!=="visible"||Number(cs.opacity)===0)return false;
    }
    return true;
  };
  const roots=Array.from(doc.querySelectorAll(".note-content #detail-desc,.note-detail .note-desc")).filter(visible);
  if(roots.length!==1)return null;
  const root=roots[0];
  if(Array.from(root.querySelectorAll("button,video,textarea,nav,aside,footer,[role=button],.author-wrapper,.date,.comments-container,.comment-item,.recommend-container,.engage-bar"))
    .some(visible))return null;
  const clean=s=>s.normalize("NFKC").replace(/[\s\u200b\ufeff]+/gu,"");
  const topics=Array.from(root.querySelectorAll("a.tag,.note-topic,[data-type=topic]"))
    .filter(visible).filter(t=>t.innerText?.trim().startsWith("#")).map(t=>clean(t.innerText));
  const screen=clean(root.innerText);
  const clipped=doc.defaultView.getComputedStyle(root);
  const clamp=Number.parseInt(clipped.webkitLineClamp??"",10);
  if(clamp>0&&root.scrollHeight>root.clientHeight+1)return null;
  return {screen,topics,linkCount:Array.from(root.querySelectorAll("a")).filter(visible).length};
}

export function verifyCaption(rows,visible,tagsCount) {
  if(!visible||!Array.isArray(visible.topics)||visible.topics.length!==tagsCount||tagsCount>20)return false;
  let boundary=visible.screen.length;
  const pieces=[];
  // Match each visible topic in reverse source order. Never strip arbitrary
  // author prose prefixed with '#'. A disagreement is a failed read.
  for(let i=tagsCount-1;i>=0;i--){
    const topic=visible.topics[i];
    if(!topic.startsWith("#")||topic.length>boundary)return false;
    const found=visible.screen.lastIndexOf(topic,boundary-topic.length);
    if(found<0)return false;
    pieces.unshift(visible.screen.slice(found+topic.length,boundary));
    boundary=found;
  }
  return normalize(rows.join(""))===visible.screen.slice(0,boundary)+pieces.join("");
}

export async function readTarget(page,entry) {
  const start=page.url(),info=await inspect(page);
  if(info.gate)return {status:info.gate,info};
  if(entry.site==="wx"){
    if(start!==entry.url||info.route!=="article")return {status:"identity_mismatch",info};
    const first=await readWeChatEvidence(page,entry.url,{platformTarget,readPlatformPage});
    await pause(1300);
    const second=await readWeChatEvidence(page,entry.url,{platformTarget,readPlatformPage});
    const proof=inspectPair(first,second);
    return {info,status:"verified_region",rows:first.lines,metrics:proof.lines,complete:true,matched:true,tags:0};
  }
  if(!entry.identity||officialNoteId(start)!==entry.identity)return {status:"no_verified_identity",info};
  const expected={id:entry.identity,title:entry.title};
  const first=noteEnvelope(expected,await readVisibleNote(page,expected));
  const screen1=await page.evaluate(noteCrossCheck);
  await pause(1350);
  const second=noteEnvelope(expected,await readVisibleNote(page,expected));
  const screen2=await page.evaluate(noteCrossCheck);
  const end=await inspect(page);
  if(end.gate||page.url()!==start||first.tags!==second.tags||first.lines.length!==second.lines.length||
      first.lines.some((t,i)=>t!==second.lines[i]))return {status:end.gate??"unstable",info:end};
  const hasText=!!first.lines.length&&/[\p{L}\p{N}]/u.test(normalize(first.lines.join("")));
  const crossChecked=!!screen1&&!!screen2&&screen1.screen===screen2.screen&&
    JSON.stringify(screen1.topics)===JSON.stringify(screen2.topics)&&
    verifyCaption(first.lines,screen1,first.tags)&&verifyCaption(second.lines,screen2,second.tags);
  if(!crossChecked)return {info:end,status:"unconfirmed_region",matched:true,tags:first.tags,complete:false};
  return {info:end,status:hasText?"verified_region":end.media?"media_only":first.tags?"tags_only":"no_prose",rows:first.lines,metrics:first.lengths,
    complete:!!hasText,matched:true,tags:first.tags,crossChecked,onlyTopicLinks:screen2.linkCount===first.tags,
    topicLabels:screen2.topics,
    regionUnits:[...screen2.screen].length,topicUnits:[...screen2.topics.join("")].length};
}
