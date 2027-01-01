// Trusted observation layer. A reader program never sees a URL, text,
// page handle, UID or the private lookup that binds offsets to content.
export const normalize = t => t.normalize("NFKC").replace(/[\s\u200b\ufeff]+/gu,"");
const units = t => [...normalize(t)].length;
const titleKey = t => normalize(t.replace(/\s*-\s*小红书\s*$/u,""));
const xhsOrigin = new Set(["https://www.xiaohongshu.com","https://xiaohongshu.com"]);

export function officialNoteId(raw) {
  try {
    const u = new URL(raw);
    if (!xhsOrigin.has(u.origin) || u.username || u.password) return null;
    return /^\/(?:explore|search_result|discovery\/item)\/([0-9a-f]{24})\/?$/u.exec(u.pathname)?.[1] ?? null;
  } catch { return null; }
}

// A card can have an image link and a title link. Never use title similarity
// as identity. Only return a position. No transfer of query or access data.
export function officialCard(expected, cards) {
  if (!/^[a-f0-9]{24}$/u.test(expected.id) || !titleKey(expected.title)) return null;
  const indexes = cards.flatMap((c,i) =>
    c.visible === true && officialNoteId(c.href) === expected.id &&
    titleKey(c.label) === titleKey(expected.title) ? [i] : []);
  return indexes.length === 1 ? indexes[0] : null;
}

export function noteEnvelope(expected, detail) {
  const title = titleKey(expected.title);
  if (!title || !expected.id || detail.blocked || !detail.boundary ||
      officialNoteId(detail.location) !== expected.id || titleKey(detail.heading) !== title ||
      !detail.visible || detail.expanded !== true)
    throw Error("unverified_note");
  const lines = [], lengths = [];
  let tags = 0;
  for (const node of detail.author) {
    if (node.role === "topic") { tags++; continue; }
    if (node.role !== "text" || node.visible !== true) throw Error("ambiguous_caption");
    for (const row of node.value.split(/\r\n?|\n/u)) {
      const t = row.trim();
      if (!normalize(t) || normalize(t) === title) continue;
      if (/^(?:#[^#\s]+\s*)+$/u.test(t)) { tags++; continue; }
      lines.push(t);
      lengths.push(units(t));
    }
  }
  if (lines.length > 480 || lengths.reduce((n,v)=>n+v,0) > 32000) throw Error("oversize_note");
  if (/展开全文|(?:…|\.{3})\s*$/u.test(lines.at(-1) ?? "")) throw Error("possibly_truncated");
  // Reject an apparent caption made entirely of a repeated heading plus
  // unmarked topics, or a fallback status message in the author region.
  // Do not edit a genuine caption merely for mentioning a login or a tag.
  const prose=normalize(lines.join("\n").replace(/(?:^|\s)#[^#\s]+#?/gu,""));
  if(lines.length&&(!prose||prose===title||
      /^(?:登录后(?:查看|阅读)(?:完整)?(?:笔记|内容|全文)|请先登录|打开小红书(?:App|客户端)?(?:查看|阅读)?|笔记(?:已删除|不存在)|当前笔记暂时无法浏览|\[图片\]|请完成(?:安全)?验证|加载中|展开全文)[。.！!…]*$/iu.test(prose)))
    throw Error("no_prose");
  return {lines, lengths, tags};
}

// A host-side precondition for consuming a decision. Any body stays with
// the local caller. Only lengths and region codes are used in experiments.
export function materialize(first, second, indexes) {
  if (!first.length || first.length !== second.length || first.length !== indexes.length ||
      first.some((s,i)=>indexes[i] !== i || !normalize(s) || s !== second[i]))
    throw Error("incomplete_selection");
  return first.join("\n");
}

// A long post may have more paragraphs than the VM's index budget.
// Join adjacent complete paragraphs locally; never sample a prefix or cut
// through a word. A full selection must reconstitute the exact original.
export function articleBlocks(lines) {
  if(!Array.isArray(lines)||!lines.length||lines.length>30000||
     lines.some(t=>typeof t!=="string"||!normalize(t)))throw Error("invalid_paragraphs");
  const width=Math.ceil(lines.length/480);
  const result=[];
  for(let i=0;i<lines.length;i+=width)result.push(lines.slice(i,i+width).join("\n"));
  if(result.join("\n")!==lines.join("\n"))throw Error("lost_boundary");
  return result;
}

// Called in the page via the existing reader's Playwright context.
// Do not inspect scripts, browser storage, hidden state or network traffic.
export function visibleArticle(doc = globalThis.document) {
  const isVisible = el => {
    if (!el.getClientRects().length) return false;
    for (let node=el; node; node=node.parentElement) {
      const style=doc.defaultView.getComputedStyle(node);
      if (node.hidden || node.getAttribute("aria-hidden")==="true" || style.display==="none" ||
          style.visibility!=="visible" || Number(style.opacity)===0) return false;
    }
    return true;
  };
  const get = q => [...doc.querySelectorAll(q)].filter(isVisible);
  const roots = get("#js_content");
  if (roots.length !== 1 || get(".login-mask,.login-modal,.captcha-container,.verify-mask,.paywall,.weui-msg,.page_msg,#js_verify,#js_pay_area,.pay_reading_area").length)
    return null;
  const root=roots[0];
  if (get("#js_content :is(aside,footer,nav,input,textarea,.comment-item,.recommend-container,.related-notes,#js_cmt_area)").length)
    return null;
  const walker=doc.createTreeWalker(root,5);
  const range=doc.createRange();
  const controls=["button","[role=button]",".code-snippet__line-index",".rich_media_tool",
    "mp-common-profile",".profile_container",".qr_code_pc","#js_pc_qr_code","#js_bottom_ad_area",
    "#js_share_content",".reward_area"].join(",");
  const clean=t=>t.normalize("NFKC").replace(/[\s\u200b\ufeff]+/gu,"");
  let last, scanned=0, full="", excluded=0;
  const lines=[];
  for (let text=walker.nextNode(); text; text=walker.nextNode()) {
    if (++scanned>60000) return null;
    if(text.nodeType===1) {
      if(text.tagName==="BR"&&isVisible(text)&&!text.closest(controls))last=undefined;
      continue;
    }
    const parent=text.parentElement;
    if (!parent || !isVisible(parent) || !clean(text.data)) continue;
    range.selectNodeContents(text);
    if (![...range.getClientRects()].some(r=>r.height>0 && r.width>0)) continue;
    full+=text.data;
    if (parent.closest(controls)) { excluded+=clean(text.data).length; continue; }
    const group=parent.closest("p,section,div,h1,h2,h3,h4,h5,h6,li,blockquote,pre,td,th") ?? root;
    if (group!==last) lines.push("");
    lines[lines.length-1]+=text.data;
    last=group;
  }
  return {lines:lines.map(s=>s.trim()), excluded, paintMatches:clean(full)===clean(root.innerText),
    title:get("#activity-name,.rich_media_title")[0]?.innerText ?? ""};
}

export async function readWeChatEvidence(page, requested, {platformTarget, readPlatformPage}) {
  const current=page.url(), parsed=new URL(requested);
  if (parsed.origin!=="https://mp.weixin.qq.com" || parsed.username || parsed.password ||
      parsed.hash || current!==parsed.href) throw Error("identity");
  const target=platformTarget(current,"wechat_official_article",requested);
  if(!target || "code" in target) throw Error("blocked");
  const original=await page.evaluate(readPlatformPage,{...target,maxCharacters:80000});
  if (original.code || !original.title || !original.text) throw Error("missing");
  // Playwright passes undefined to the callback. Supply document in the
  // in-browser binding, never a serialized DOM or a hidden page copy.
  const snapshot=await page.evaluate(visibleArticle);
  if (!snapshot || page.url()!==current || !snapshot.title ||
      normalize(original.title)!==normalize(snapshot.title)) throw Error("unverified");
  const text=normalize(snapshot.lines.join(""));
  const reference=normalize(original.text);
  if (text.length<60 || text.length>80000) throw Error("size");
  return {lines:articleBlocks(snapshot.lines), paragraphs:snapshot.lines.length,
    title:snapshot.title, reference, excludes:snapshot.excluded,
    agrees:text===reference && snapshot.paintMatches, paintMatches:snapshot.paintMatches};
}

export function inspectPair(a,b) {
  const indexes=a.lines.map((_,i)=>i);
  const exact=materialize(a.lines,b.lines,indexes);
  if (a.title!==b.title || a.paragraphs!==b.paragraphs || !a.agrees || !b.agrees || normalize(exact)!==a.reference ||
      a.reference!==b.reference) throw Error("reader_disagreement");
  return {lines:a.lines.map(units), stable:true, matched:true, chars:units(exact), controls:a.excludes};
}
