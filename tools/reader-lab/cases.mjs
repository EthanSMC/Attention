import {frame,recovery} from "./frames.mjs";
import {Probe} from "./contract.mjs";
import {accessSchema} from "./protocol.mjs";
import {createHash} from "node:crypto";

const layouts={
  wx:["native","semantic","byline","columns","figure","narrow","shell","empty","ambiguous","duplicate","gates"],
  xhs:["native","semantic","caption","mobile","figure","short","shell","empty","ambiguous","duplicate","gates"],
};
const titles=["河岸巡查记录","从北门进入的步行路线","三月观测复盘","简短旅行笔记"];
const development=["清晨沿江边步道向东走，入口旁有一片湿地。","午后天气转阴，维修区域需要提前绕行。","公告补充了沿途的安全须知，还标明了避雨位置。","雨后地面很滑，最后一班接驳车在傍晚发出。"];
const independent=["上午开放的展厅分布在两座建筑内，建议先到东馆。","本周末的临时展览取消了，已预约的观众可在线改期。","服务台旁张贴了关于如何更新登录信息的说明。","如果带轮椅参观，入口北侧有坡道和电梯。"];
function synthetic({site,layout,noise,paragraphs},position,held=false) {
  const pool=held?independent:development;
  const text=Array.from({length:paragraphs},(_,i)=>pool[(i+position)%pool.length]);
  const body=text.map(s=>"<p>"+s+"</p>").join("");
  const title="<h1>"+titles[position%titles.length]+"</h1>";
  const comments='<section class="'+(held?"related-comments":"comments-container")+'"><h3>讨论</h3><p>有读者在留言区分享了另外一条交通路线，信息尚待核对。</p></section>';
  const noiseHtml='<aside class="related-notes"><a>大家也在读的另一篇内容。</a></aside>';
  const pre=noise==="after"?"":comments+noiseHtml;
  const post=noise==="before"?"":comments+noiseHtml;
  const hidden='<p style="display:none">隐藏正文不可见</p><script type="application/json">{"text":"仅脚本内可见"}</script>';
  const caption=site==="wx"?"wx-article-text":"post-caption";
  const root=site==="wx"?'id="js_content"':'id="detail-desc"';
  const attr=held?'class="entry-body"':'class="story-content"';
  let target=text.join(" ");
  let inner;
  let first=null;
  switch(layout) {
    case "native": inner=title+"<div "+root+">"+body+hidden+"</div>";break;
    case "semantic": inner="<article>"+title+"<section "+attr+">"+body+"</section></article>";break;
    case "byline": inner='<main><header>'+title+'<span>研究团队</span></header><div itemprop="articleBody">'+body+'</div><footer>阅读原文</footer></main>';break;
    case "columns": inner="<article>"+title+text.map(s=>"<section><p>"+s+"</p></section>").join("")+"</article>";break;
    case "caption": inner='<div class="note-detail"><div class="author-wrapper">小张</div><div class="'+caption+'">'+body+"</div></div>";break;
    case "mobile": inner='<main class="note-detail"><header>'+title+'</header><section itemprop="description">'+body+"</section></main>";break;
    case "figure": inner="<article>"+title+"<figure><img><figcaption>"+body+"</figcaption></figure></article>";break;
    case "narrow": inner="<div "+root+"><span>"+text[0].slice(0,3)+"</span><b>"+text[0].slice(3)+"</b>"+hidden+"</div>";target=text[0];break;
    case "short": inner='<div class="note-content"><span class="desc">'+(held?"今晚有雨，路滑。":"今日闭馆。")+"</span></div>";target=held?"今晚有雨，路滑。":"今日闭馆。";break;
    case "empty": inner='<div class="author-wrapper">作者名</div><div '+root+'><img alt="图片仍在加载"></div>';target="";break;
    case "ambiguous": inner='<main><article><p>'+text[0]+'</p></article><article><p>'+pool[(position+1)%4]+'</p></article></main>';target="";break;
    case "duplicate": inner='<article><section '+attr+'>'+body+'</section><section '+attr+'>'+body+'</section></article>';break;
    case "shell": first='<div id="app"><div class="skeleton">加载中</div></div>';inner="<article><section "+attr+">"+body+"</section></article>";break;
    case "gates": inner='<article><section '+attr+'>'+body+'</section></article>';break;
    default: throw new Error("unknown_layout");
  }
  const html=pre+inner+post+hidden;
  return {site,html,first,target,layout,gate:"open",action:target?"read":"insufficient"};
}

function sealed(site,index) {
  // Separate templates, nesting, vocabulary, noise placement and negatives.
  const x=independent;
  const t=x[index%x.length], v=x[(index+1)%x.length];
  const full=t+" "+v, paragraphs="<p>"+t+"</p><p>"+v+"</p>";
  const head="<header><h2>周末服务调整</h2><span>展览馆</span></header>";
  const aside='<aside><article><p>相关活动由论坛主办，需单独预约。</p></article></aside>';
  const footer='<div class="comments"><p>某位参观者询问行李寄存问题，工作人员没有回复。</p></div>';
  const native=site==="wx"?'class="rich_media_content"':'class="note-content"';
  const platformBody=site==="wx"?paragraphs:'<section class="desc">'+paragraphs+"</section>";
  const shapes=[
    [head+"<div "+native+">"+platformBody+"</div>"+footer,full],
    ["<main>"+head+"<article><div class='entry-body'>"+paragraphs+"</div></article></main>"+footer,full],
    [aside+"<div itemprop='articleBody'>"+paragraphs+"</div>"+footer,full],
    ["<article>"+head+"<figure><figcaption>"+t+"</figcaption></figure></article>"+aside,t],
    ["<article>"+head+"<section>"+paragraphs+"</section>"+"<button>赞</button></article>"+footer,full],
    [head+aside+footer,""],
    ["<main><article><p>"+t+"</p></article><article><p>"+v+"</p></article></main>"+footer,""],
    ["<div "+native+" hidden>"+paragraphs+"</div>"+footer,""],
    ["<article><div class='entry-body'>"+paragraphs+"</div></article>"+aside,full],
    ["<article><p>"+t+"</p><p>"+t+"</p><p>"+v+"</p></article>",t+" "+t+" "+v],
    ["<main><section itemprop='description'>"+paragraphs+"</section></main>"+footer,full],
    ["<aside><p>"+t+"</p></aside>"+head+footer,""],
  ];
  const [html,target]=shapes[index];
  return {site,html,target,first:index===8?'<main id="root"></main>':null,
    gate:"open",action:target?"read":"insufficient",layout:"sealed"};
}

export function buildFixture(spec, id) {
  const {site,first,html,gate,action,target,layout}=spec;
  return {id,site,layout,action,target,gate,html:first??html,
    frame:frame(site,first??html,gate,Boolean(first)),
    rendered:first ? frame(site,html,gate,false):null};
}

export function cases(split="development") {
  const held=split==="held";
  const out=[];
  const add=spec=>out.push(buildFixture(spec,(held?"H":"D")+String(out.length+1).padStart(2,"0")));
  for(const site of ["wx","xhs"]) {
    if(held)for(let i=0;i<12;i++)add(sealed(site,i));
    else for(const [i,layout] of layouts[site].entries()){
      for(const blast of [0,1])add(synthetic({site,layout,noise:blast?"before":"after",paragraphs:blast?2:3},i+blast));
    }
    for(const gate of ["verify","login","unavailable","gone","denied","transient"]) {
      add({site,gate,html:"",first:null,layout:"boundary",action:recovery[gate],target:""});
    }
    if(!held){
      // Known failure from the first public replay. A photo count or an
      // interface label inside the wrapper is not author evidence.
      const wrappers=site==="xhs"
        ? ['<div class="note-content"><div class="image">第 2 张，剩余 4 张</div></div>',
          '<div class="note-content"><div id="detail-title">周末旅行</div><div class="bottom-container">首发于周日</div></div>']
        : ['<div class="rich_media_inner"><div class="profile_container">公众号简介</div></div>',
          '<div id="img-content"><h1>原文标题</h1><span id="js_name">公众号作者</span></div>'];
      for(const html of wrappers)add({site,html,gate:"open",layout:"empty",action:"insufficient",target:""});
    }
  }
  return out;
}

// Additional independent templates for the next sealed round. The agent is
// not sent their markup, labels or measurements at any point during search.
export function secondAudit(){
  const out=[];
  for(const site of ["wx","xhs"]){
    const body="通知已更新。现场人数有限，建议先在入口领取号码牌。";
    const tail="换乘提醒。末班车提前到下午五点发车。";
    const main=body+" "+tail;
    const noise='<section class="comments-container"><p>访客评论不代表作者的意见。</p></section>';
    const feed='<aside><a>推荐阅读</a><section class="story-content"><p>下一篇文章摘要。</p></section></aside>';
    const shots=[
      ['<article><header>春季开放安排</header><section><p>'+body+'</p></section><section><strong>'+tail+'</strong></section></article>',main],
      ['<main><div itemprop="articleBody"><div>'+body+'</div><div>'+tail+'</div></div></main>',main],
      ['<article><figure><figcaption>'+body+'</figcaption></figure><figure><figcaption>'+tail+'</figcaption></figure></article>',main],
      ['<main><div class="gallery"><div class="frame">看大图</div></div></main>',""],
      ['<article><h1>发布说明</h1><div aria-hidden="true">'+body+'</div></article>',""],
      ['<article><p>'+body+'</p></article><article><p>'+tail+'</p></article>',""],
      [site==="xhs"?'<div class="note-content"><div id="detail-desc"><span>'+body+'</span><span>'+tail+'</span></div></div>':
        '<div id="js_content"><p>'+body+'</p><p>'+tail+'</p></div>',main],
    ];
    for(const [html,target] of shots)add(html,target);
    function add(html,target) {
      out.push(buildFixture({site,html:noise+html+feed,target,gate:"open",layout:"sealed",
        action:target?"read":"insufficient"},"V"+(out.length+1)));
    }
  }
  return out;
}
export function buildProbe(value,id) {
  const probe=Probe.parse(value);
  const index=Number.parseInt(createHash("sha256").update(JSON.stringify(probe)).digest("hex").slice(0,4),16);
  return buildFixture(synthetic(probe,index),id);
}

// These represent observed access conditions, not reconstructions of user pages.
export function replaySignals(counts){
  const shape=accessSchema.parse(counts);
  const output=[];
  for(const [site,gate,n] of [["wx","verify",shape.wxVerify],["xhs","login",shape.xhsLogin],["xhs","unavailable",shape.xhsUnavailable]]){
    for(let i=0;i<n;i++)output.push(buildFixture({site,gate,action:recovery[gate],target:"",html:"",layout:"access"},"R"+(output.length+1)));
  }
  return output;
}
