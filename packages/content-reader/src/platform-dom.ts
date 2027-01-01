import type { ReadFailureCode } from "@attention/content-reader-contracts";
import type { Platform } from "./platform-target.js";

export interface PlatformPage {
  code: ReadFailureCode | null;
  text: string | null;
  title: string | null;
  author: string | null;
  date: string | null;
}

// Also passed to Page.evaluate by the consented private reader. Keep it
// self-contained, read-only and limited to rendered article/author fields.
// Never inspect boot scripts, page state, hidden copies, image URLs or cookies.
export function readPlatformPage(
  target: { site: Platform; id: string; maxCharacters?: number },
  doc: Document = document,
): PlatformPage {
  const wechat = target.site === "wechat_official_article";
  const empty = { text: null, title: null, author: null, date: null };
  const excluded = new Set(doc.querySelectorAll([
    "script", "style", "noscript", "svg", "template", "nav", "aside", "footer",
    "iframe", "[hidden]", "[aria-hidden='true']", "[role='navigation']", "[role='complementary']",
    "#js_cmt_area", "#js_pc_qr_code", "#js_bottom_ad_area", "#js_share_content",
    ".rich_media_tool", ".qr_code_pc", ".reward_area", ".profile_container", "mp-common-profile",
    ".code-snippet__line-index", ".comment-item", ".comments-container", ".comments-el",
    ".related-notes", ".recommend-container", ".note-detail-follow-btn", ".engage-bar",
  ].join(",")));
  const clean = (s: string) => s.replace(/[\u200b\ufeff]/gu, "").replace(/\s+/gu, " ").trim();
  const hidden = (el: HTMLElement) => {
    if (excluded.has(el)) return true;
    const style = doc.defaultView?.getComputedStyle?.(el) ?? el.style;
    return /^none\b/iu.test(style?.display ?? "") ||
      /^(?:hidden|collapse)\b/iu.test(style?.visibility ?? "") ||
      /^0(?:\.0*)?(?:\s*!important)?$/iu.test(style?.opacity ?? "");
  };
  const visible = (el: HTMLElement) => {
    for (let node: HTMLElement | null = el; node; node = node.parentElement) {
      if (hidden(node)) return false;
    }
    return true;
  };
  const matches = (selector: string) => [...doc.querySelectorAll<HTMLElement>(selector)].filter(visible);
  const first = (selector: string) => matches(selector)[0];
  // Both sides of a block need a separator. Inline spans can be parts
  // of one word. Walk iteratively without mutating the live document.
  const blocks = new Set("BR P SECTION DIV LI H1 H2 H3 H4 H5 H6 BLOCKQUOTE PRE TR TD TH".split(" "));
  const controls = new Set(doc.querySelectorAll("button, form, input, textarea, select, [role='button']"));
  const visibleText = (root: HTMLElement, includeControls = false) => {
    const pieces: string[] = [];
    const pending: (Node | null)[] = Array.from(root.childNodes).reverse();
    while (pending.length) {
      const node = pending.pop();
      if (!node) {
        pieces.push(" ");
      } else if (node.nodeType === 3) {
        pieces.push(node.textContent ?? "");
      } else if (node.nodeType === 1) {
        const el = node as HTMLElement;
        if (hidden(el) || (!includeControls && controls.has(el))) continue;
        if (blocks.has(el.tagName)) {
          pieces.push(" ");
          pending.push(null);
        }
        for (let child = el.lastChild; child; child = child.previousSibling) pending.push(child);
      }
    }
    return clean(pieces.join(""));
  };
  const field = (selector: string) => {
    const el = first(selector);
    return el ? visibleText(el).slice(0, 4096) || null : null;
  };

  const primary = wechat ? "#js_content" : "#detail-desc";
  const fallback = wechat ? ".rich_media_content, #js_image_desc" :
    ".note-content .desc, .note-content .note-text, #noteContainer .note-text, .note-detail .note-desc";
  const roots = matches(primary);
  if (!roots.length) {
    for (const el of matches(fallback)) {
      // A note-text span nested in the caption is not a second candidate.
      if (!el.parentElement?.closest(fallback)) roots.push(el);
    }
  }
  const root = roots.length === 1 ? roots[0] : undefined;

  const text = root ? visibleText(root) : "";
  // Look at notice UI, not at arbitrary words in an author's article.
  const notices = matches([
    ".weui-msg", ".weui-msg__title", ".weui-msg__desc", ".page_msg", "#js_verify",
    ".verify-mask", ".captcha-container", ".login-modal", ".login-container", ".login-mask",
    ".error-msg", ".error-wrapper", ".empty-wrapper", ".paywall", "#js_pay_area", ".pay_reading_area",
    "[role='dialog']", "[role='alert']",
  ].join(","))
    .filter(n => !root || !n.matches(".note-detail-mask, #noteContainer") || !n.contains(root))
    .map(n => visibleText(n, true).slice(0, 512));
  if (!root) {
    const body = doc.body ? visibleText(doc.body, true) : "";
    if (body.length < 512) notices.push(body);
    notices.push(clean(doc.title ?? ""), field("h1, h2") ?? "");
  } else if (/^(?:请在微信客户端打开(?:链接)?|(?:请先)?登录后(?:查看|阅读)(?:完整)?(?:笔记|全文)|(?:请)?完成(?:安全)?验证|(?:请)?(?:付费|订阅)后(?:查看|阅读)全文|该笔记已删除)[。！!…\s]*$/u.test(text)) {
    notices.push(text);
  }
  const notice = notices.join(" ");
  if (/完成(?:安全)?验证|去验证|环境异常|人机验证|安全验证|滑动验证|请进行验证/u.test(notice) ||
      first(".verify-mask, .captcha-container, input[name*='captcha' i], .g-recaptcha, .h-captcha, .cf-turnstile, form[action*='challenge' i]")) {
    return { ...empty, code: "verification_required" };
  }
  if (/登录后|请(?:先|扫码)?登录|扫码登录|登录即可/u.test(notice) ||
      first(".login-mask, .login-modal, input[type='password']")) {
    return { ...empty, code: "login_required" };
  }
  if (/访问过于频繁|操作过于频繁|访问频繁/u.test(notice)) return { ...empty, code: "rate_limited" };
  if (/已被(?:发布者|作者)?删除|已删除|作者已删除/u.test(notice)) return { ...empty, code: "source_gone" };
  if (/不存在|页面走丢|笔记不见了/u.test(notice)) return { ...empty, code: "source_not_found" };
  if (/付费后|订阅后|仅限会员|私密笔记|仅自己可见|因违规|无法(?:查看|浏览|访问)|请在微信客户端|打开小红书(?:APP|客户端)/iu.test(notice)) {
    return { ...empty, code: "access_denied" };
  }
  if (!wechat && root) {
    const id = root.closest("[data-note-id]")?.getAttribute("data-note-id");
    if (id && id !== target.id) return { ...empty, code: "unsafe_source" };
    const canonical = doc.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.getAttribute("href");
    if (canonical) {
      const declared = /^(?:https?:\/\/(?:www\.)?xiaohongshu\.com)?\/(?:explore|discovery\/item)\/([a-z0-9_-]+)(?:[/?#]|$)/iu.exec(canonical);
      if (declared && declared[1] !== target.id) return { ...empty, code: "unsafe_source" };
    }
  }

  const title = wechat ? field("#activity-name, .rich_media_title") ?? field("#img-content h1, #js_content h1") :
    field("#detail-title, .note-content .title, .note-detail .note-title");
  const author = wechat ? field("#js_author_name") ?? field("#js_name, .rich_media_meta_nickname") :
    field(".author-wrapper .username, .author-wrapper .name, .note-detail .author .name, #noteContainer .author .name");
  const date = wechat ? field("#publish_time") :
    field(".bottom-container .date, .note-content .publish-time, .note-detail .note-date");
  const metadata = { title, author, date };
  if (!root) {
    const render = !roots.length && (doc.querySelector(primary + ", " + fallback) ||
      doc.querySelector("#app, #root, #__next, [data-reactroot]"));
    return { ...metadata, code: render ? "render_required" : "evidence_insufficient", text: null };
  }

  if (!text || (target.maxCharacters !== undefined && text.length > target.maxCharacters) ||
      /^(?:加载中|正在加载|loading|展开全文|打开小红书|查看全文|点击查看大图|\[图片\]|\d+\s*\/\s*\d+)[.。…\s]*$/iu.test(text) ||
      !/[\p{Letter}\p{Number}]/u.test(text.replace(/#[^#\s]+#?/gu, ""))) {
    return { ...metadata, code: "evidence_insufficient", text: null };
  }
  return { ...metadata, text, code: null };
}
