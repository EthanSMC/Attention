import type { ReadFailureCode, SourceKind } from "@attention/content-reader-contracts";

export type Platform = "wechat_official_article" | "xiaohongshu";
export type PlatformTarget = { site: Platform; id: string } | { code: ReadFailureCode };

// The final host is authoritative. Neither a selector in third-party HTML nor
// a caller-supplied source kind can opt a different origin into these readers.
function platform(url: URL): Platform | null {
  switch (url.hostname.toLowerCase().replace(/\.$/u, "")) {
    case "mp.weixin.qq.com": return "wechat_official_article";
    case "xiaohongshu.com":
    case "www.xiaohongshu.com": return "xiaohongshu";
    default: return null;
  }
}

function identity(url: URL, site: Platform): string | null {
  if (site === "xiaohongshu") {
    return /^\/(?:explore|discovery\/item)\/([A-Za-z0-9_-]{6,128})\/?$/u.exec(url.pathname)?.[1] ?? null;
  }
  const slug = /^\/s\/([^/]+)\/?$/u.exec(url.pathname)?.[1];
  if (slug) return "slug:" + slug;
  const biz = url.searchParams.get("__biz");
  const mid = url.searchParams.get("mid");
  const idx = url.searchParams.get("idx");
  return url.pathname === "/s" && biz && mid && idx && /^\d+$/u.test(mid) && /^\d+$/u.test(idx)
    ? "message:" + encodeURIComponent(biz) + ":" + mid + ":" + idx : null;
}

export function platformTarget(
  finalUrl: string, sourceKind: SourceKind, requestedUrl?: string,
): PlatformTarget | null {
  const typed = sourceKind === "wechat_official_article" || sourceKind === "xiaohongshu";
  let url: URL;
  let original: URL | undefined;
  try {
    url = new URL(finalUrl);
    original = requestedUrl ? new URL(requestedUrl) : undefined;
  } catch {
    return { code: "unsafe_source" };
  }
  const site = platform(url);
  const expected = typed ? sourceKind : original && platform(original);
  if (!site && !expected) return null;
  if (!site || (expected && expected !== site) || !/^https?:$/u.test(url.protocol) ||
      url.username || url.password || url.port) return { code: "unsafe_source" };
  const path = url.pathname;
  if (/^\/(?:mp\/wappoc_appmsgcaptcha|(?:website-login\/)?(?:captcha|verify|verification))(?:\/|$)/iu.test(path)) {
    return { code: "verification_required" };
  }
  if (/^\/(?:login|website-login)(?:\/|$)/iu.test(path)) return { code: "login_required" };
  const id = identity(url, site);
  if (!id) return { code: "source_not_found" };
  const originalId = original && platform(original) === site ? identity(original, site) : null;
  // A WeChat slug may resolve to the publisher's message tuple.
  if (originalId && originalId !== id &&
      (site === "xiaohongshu" || originalId.split(":")[0] === id.split(":")[0])) {
    return { code: "unsafe_source" };
  }
  return { site, id };
}
