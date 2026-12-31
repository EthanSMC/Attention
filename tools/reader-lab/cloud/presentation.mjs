// This is the only data boundary for a production article. The candidate
// program never sees text. Extract verbatim spans locally, never whole posts.
import { normalize, officialNoteId } from "../acquisition/capture.mjs";
const units=s=>Array.from(s);
const part=(s,n)=>units(s).slice(0,n).join("");
const unsafe=/(?:https?:|www\.|xsec_|cookie[=:]|bearer |\p{Cc}|[\w.+-]+@[\w.-]+\.\w+|\b1[3-9]\d{9}\b|\d{15,}|(?:验证码|密码|访问令牌|提取码)\s*[:：]?[\dA-Za-z_-]{3,})/iu;
const controls=/^(?:小红书(?:\s*[-—_].*)?|微信公众平台|登录|笔记已删除|图片|视频|点击查看|展开全文|加载中|网页内容|无标题|内容不可见|当前笔记暂时无法浏览|请打开小红书.*)$/u;
function display(t) {
  if(typeof t!=="string"||unsafe.test(t)||t.includes("\u202e"))return "";
  return t.replace(/[\u200b\uFEFF]/gu,"").replace(/\s+/gu," ").trim();
}
export function publicTitle(raw,id="") {
  const t=display(raw).replace(/\s*[-—]\s*(?:小红书|微信公众平台)$/u,"").trim();
  if(!t||t===id||t.includes(id)&&!!id||/^[a-f0-9]{24}$/iu.test(t)||controls.test(t)||t.includes("@"))return "";
  return part(t,80);
}
export function sourceJob(raw) {
  if(!raw||raw.site!=="xhs"||typeof raw.canonical!=="string")throw Error("not_authorized");
  const canonical=new URL(raw.canonical);
  const id=officialNoteId(raw.canonical);
  if(!id||canonical.search||canonical.hash||!/^\/(?:explore|discovery\/item)\//u.test(canonical.pathname))throw Error("identity");
  let url=canonical.href;
  if(typeof raw.direct==="string"&&raw.direct.length<=3200&&officialNoteId(raw.direct)===id){
    const d=new URL(raw.direct);
    if(/^\/(?:explore|discovery\/item)\//u.test(d.pathname)&&!d.hash){
      const token=d.searchParams.get("xsec_token");
      const via=d.searchParams.get("xsec_source");
      if(token&&token.length<=2048&&d.searchParams.getAll("xsec_token").length===1){
        const address=new URL(d.origin+d.pathname);
        if(via&&via.length<=128)address.searchParams.set("xsec_source",via);
        address.searchParams.set("xsec_token",token);
        url=address.href;
      }
    }
  }
  const label=publicTitle(raw.title,id);
  return {key:"X01",site:"xhs",identity:id,title:label,url,lookup:label||id};
}
export function wechatLink(entry) {
  if(!entry||entry.site!=="wx"||typeof entry.canonical!=="string")throw Error("not_authorized");
  const a=new URL(entry.canonical);
  if(a.origin!=="https://mp.weixin.qq.com"||a.username||a.password||a.hash)throw Error("not_authorized");
  if(/^\/s\/[A-Za-z0-9_-]{20,40}$/u.test(a.pathname)&&!a.search)return a.href;
  if(a.pathname!=="/s"||[...a.searchParams.keys()].sort().join(",")!=="__biz,idx,mid"||
    !/^[a-zA-Z0-9+/=_-]{1,128}$/u.test(a.searchParams.get("__biz"))||
    !/^\d{1,20}$/u.test(a.searchParams.get("mid"))||!/^\d{1,6}$/u.test(a.searchParams.get("idx")))throw Error("not_authorized");
  if(entry.direct){
    const d=new URL(entry.direct);
    if(d.origin===a.origin&&d.pathname===a.pathname&&!d.username&&!d.password&&!d.hash&&
       ["__biz","mid","idx"].every(k=>d.searchParams.getAll(k).length===1&&d.searchParams.get(k)===a.searchParams.get(k))&&
       d.searchParams.getAll("sn").length===1&&/^[a-f0-9]{16,64}$/iu.test(d.searchParams.get("sn")))
      a.searchParams.set("sn",d.searchParams.get("sn"));
  }
  return a.href;
}
const unwanted=/(?:点个在看|点击(?:关注|原文|阅读原文)|长按识别|扫描二维码|关注公众号|赞和在看|点赞收藏|未经授权|转载声明|免责声明|请加微信|商务合作|往期回顾|图源[：:]|来源[：:]|相关阅读|阅读原文|分享给朋友|图片仅供|点击蓝字|本文转自)/u;
const noise=new Set("这个 一个 因为 我们 你们 他们 今天 这里 没有 不是 以及 自己 我觉得 不要 就是 真的 视频 图片 作者 文章 公众号 小红书 笔记 推荐 分享 正文 标题".split(" "));
const terms=s=>Array.from(new Intl.Segmenter("zh-CN",{granularity:"word"}).segment(s))
  .filter(t=>t.isWordLike).map(t=>t.segment).filter(t=>units(t).length>=2&&units(t).length<=18&&!noise.has(t)&&
      /[\p{Script=Han}\p{L}]/u.test(t)&&!unsafe.test(t));
const cleanTags=items=>Array.from(new Set(items.map(t=>display(t).replace(/^#/u,"").trim()).filter(t=>
  t&&units(t).length<=22&&!/[\s#@:<>/\\]/u.test(t)&&!controls.test(t)&&!unwanted.test(t)&&!noise.has(t)&&
  !/^[0-9]+$/u.test(t)))).slice(0,5);

export function presentation(heading,rows,topics=[],kind="ready"){
  const title=publicTitle(heading);
  if(!title)return {state:"unresolved"};
  if(kind==="media")return {state:"media",title,brief:null,labels:cleanTags(topics),chars:0};
  const raw=rows.join("\n");
  const chars=units(normalize(raw)).length;
  if(!chars||chars>80000||normalize(raw)===normalize(title))return {state:"unresolved"};
  const limit=Math.min(138,Math.floor(chars*0.48));
  const head=terms(title);
  const candidates=[];
  const uses=new Map();
  const seen=new Set();
  for(const line of rows){
    for(const segment of line.split(/(?<=[。！？!?；])|[\r\n]+/u)){
      const s=display(segment);
      if(!s||s.length<7||unwanted.test(s)||controls.test(s)||s===title||seen.has(s)||s.startsWith("#")||
        !/[\p{Script=Han}\p{L}]/u.test(s)||/^(?:编辑于|发布于|本文作者|记者[：:]|声明[：:])/u.test(s))continue;
      seen.add(s);
      const words=Array.from(new Set(terms(s)));
      for(const t of words)uses.set(t,(uses.get(t)??0)+1);
      candidates.push({s,words,i:candidates.length});
      if(candidates.length>=180)break;
    }
    if(candidates.length>=180)break;
  }
  const sorted=[...uses].sort((a,b)=>b[1]-a[1]).filter(t=>t[1]>=2).map(t=>t[0]);
  const labels=cleanTags([...topics,...head.filter(t=>uses.has(t)),...sorted,...head]);
  const key=new Set([...head,...sorted.slice(0,7)]);
  for(const item of candidates){
    const n=units(item.s).length;
    item.score=(item.words.filter(t=>key.has(t)).length*3)+Math.min(4,n/14)+
      (item.i<2?2:0)+(n>limit?-3:1)+(/[0-9]/u.test(item.s)?1:0);
  }
  const ranked=candidates.sort((a,b)=>b.score-a.score||a.i-b.i);
  const selected=[];
  let used=0;
  for(const item of ranked){
    if(used+units(item.s).length+(used?1:0)>limit)continue;
    if(selected.some(t=>t.s.includes(item.s)||item.s.includes(t.s)))continue;
    selected.push(item);used+=units(item.s).length+(used?1:0);
    if(selected.length>=2)break;
  }
  let brief=selected.sort((a,b)=>a.i-b.i).map(t=>t.s).join(" ");
  if(!brief&&ranked.length&&limit>=15){
    const excerpt=part(ranked[0].s,limit-1);
    const last=Math.max(excerpt.lastIndexOf("，"),excerpt.lastIndexOf("。"),excerpt.lastIndexOf("、"),excerpt.lastIndexOf(","));
    brief=(last>=12?excerpt.slice(0,last):excerpt).trimEnd()+"…";
  }
  if(!brief||unsafe.test(brief)||units(brief).length>limit||normalize(brief)===normalize(raw))brief=null;
  return {state:"ready",title,brief,labels,chars};
}
