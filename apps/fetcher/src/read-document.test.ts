import { describe, expect, it, vi } from "vitest";
import { ReadResultSchema } from "@attention/content-reader-contracts";
import { readDocument, parseRetryAfter, BrowserUnavailableError } from "./read-document.js";
import { FetcherError } from "./errors.js";

const input = {url: "https://example.com/article", sourceKind: "generic_web" as const,
  request_ref: "request1", attempt_ref: "attempt1", signal: new AbortController().signal};
const shell = {body: '<html><body><div id="app"></div><script src="/app.js"></script></body></html>',
  contentType: "text/html", finalUrl: input.url, status: 200, redirects: []};
const article = {html: "<html><body><article><p>A controlled synthetic article about public reading and bounded resource handling.</p></article></body></html>", finalUrl: input.url, status: 200};

describe("readDocument", () => {
  it.each([
    ["xiaohongshu", "https://www.xiaohongshu.com/explore/abc123", "https://www.xiaohongshu.com/404", "source_not_found"],
    ["xiaohongshu", "https://www.xiaohongshu.com/explore/abc123", "https://www.xiaohongshu.com/explore/def456", "unsafe_source"],
    ["wechat_official_article", "https://mp.weixin.qq.com/s/abc", "https://mp.weixin.qq.com/s/def", "unsafe_source"],
    ["wechat_official_article", "https://mp.weixin.qq.com/s/abc", "https://mp.weixin.qq.com/mp/wappoc_appmsgcaptcha", "verification_required"],
  ] as const)("rejects a platform redirect from %s to another destination (%s → %s)", async (sourceKind, url, finalUrl, code) => {
    const read = vi.fn(async () => article);
    const result = await readDocument({ ...input, sourceKind, url }, {
      staticRead: async () => ({ ...shell, finalUrl,
        body: '<h1 id="activity-name">其他人</h1><div id="js_content">错文章</div><div id="detail-desc">错笔记</div>' }),
      browser: { read }, now: Date.now,
    });
    expect(result).toMatchObject({ outcome: "blocked", code, evidence_kind: "none" });
    expect(read).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("其他人");
  });

  it("can read the same Xiaohongshu note after rendering without copying comments", async () => {
    const url = "https://www.xiaohongshu.com/discovery/item/abc123";
    const read = vi.fn(async () => ({
      status: 200, finalUrl: "https://www.xiaohongshu.com/explore/abc123",
      html: '<div id="detail-title">散步路线</div><div id="detail-desc">今天从东门走到西门。</div><p>评论区</p>',
    }));
    const result = await readDocument({ ...input, sourceKind: "xiaohongshu", url }, {
      staticRead: async () => ({ ...shell, finalUrl: url }), browser: { read }, now: Date.now,
    });
    expect(result).toMatchObject({ outcome: "ready", temporary_text: "今天从东门走到西门。", metadata: { title: "散步路线" },
      attempts: [{ method: "static" }, { method: "browser" }] });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("waits for visible WeChat content and stops on a rendered verification notice", async () => {
    const url = "https://mp.weixin.qq.com/s/hidden";
    const hidden = '<div id="js_content" style="visibility:hidden;opacity:0">未显示的文章</div>';
    const read = vi.fn(async () => ({
      status: 200, finalUrl: url, html: '<div class="weui-msg">当前环境异常，请完成验证。</div>' + hidden,
    }));
    const result = await readDocument({ ...input, sourceKind: "wechat_official_article", url }, {
      staticRead: async () => ({ ...shell, finalUrl: url, body: hidden }), browser: { read }, now: Date.now,
    });
    expect(result).toMatchObject({ outcome: "blocked", code: "verification_required", recovery: "needs_action" });
    expect(JSON.stringify(result)).not.toContain("未显示的文章");
    expect(read).toHaveBeenCalledTimes(1);
  });
  it("reports an upstream verification redirect as needs_action, never security-stop or browser fallback", async () => {
    const read = vi.fn(async () => article);
    const result = await readDocument(input, { staticRead: async () => { throw new FetcherError("verification_required", "Source requires verification"); }, browser: { read }, now: () => 100 });
    expect(result).toMatchObject({ outcome: "failed", code: "verification_required", scope: "source", recovery: "needs_action", evidence_kind: "none", attempts: [{ method: "static" }] });
    expect(read).not.toHaveBeenCalled();
  });
  it.each([429, 503])("retains new-reader dependency retry and source Retry-After for HTTP %s", async status => {
    const read = vi.fn(async () => article);
    expect(await readDocument(input, {staticRead: async () => ({...shell, status, body: "", retryAfter: "30"}), browser: {read}, now: () => 100}))
      .toMatchObject({recovery: "retry_later", scope: "dependency", retry_after_ms: 30000, attempts: [{method: "static"}]});
    expect(read).not.toHaveBeenCalled();
  });
  it("extracts actual browser article evidence after one static shell", async () => {
    const result = await readDocument(input, {staticRead: async () => shell,
      browser: {read: async () => article}, now: () => 100});
    expect(result).toMatchObject({outcome: "ready", temporary_text: expect.stringContaining("controlled synthetic article"),
      attempts: [{method: "static"}, {method: "browser"}]});
    expect(ReadResultSchema.safeParse(result).success).toBe(true);
  });
  it("pauses when browser evidence is still empty without a second render", async () => {
    const read = vi.fn(async () => ({...article, html: shell.body}));
    expect(await readDocument(input, {staticRead: async () => shell, browser: {read}, now: () => 100}))
      .toMatchObject({code: "render_required", recovery: "pause", attempts: [{method: "static"}, {method: "browser"}]});
    expect(read).toHaveBeenCalledTimes(1);
  });
  it.each([[403, "", "access_denied"], [429, "", "rate_limited"],
    [200, "<h1>Verification required</h1>", "verification_required"]])("does not render source refusal %s", async (status, body, code) => {
    const read = vi.fn(async () => article);
    expect(await readDocument(input, {staticRead: async () => ({...shell, status: Number(status), body: String(body)}), browser: {read}, now: () => 100}))
      .toMatchObject({code, attempts: [{method: "static"}]});
    expect(read).not.toHaveBeenCalled();
  });
  it("rejects unsafe input before static or browser requests", async () => {
    const staticRead = vi.fn(async () => shell);
    expect(await readDocument({...input, url: "http://169.254.169.254/"}, {staticRead, browser: null, now: () => 100}))
      .toMatchObject({code: "unsafe_source", recovery: "stop"});
    expect(staticRead).not.toHaveBeenCalled();
  });
  it("pauses when no browser backend exists", async () => {
    expect(await readDocument(input, {staticRead: async () => shell, browser: null, now: () => 100}))
      .toMatchObject({code: "browser_backend_unavailable", recovery: "pause"});
  });
  it.each(["static", "browser"])("propagates cancellation during %s", async (phase) => {
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    const pending = (signal: AbortSignal) => new Promise<never>((_resolve, reject) => {
      seen = signal; signal.addEventListener("abort", () => reject(new Error("cancelled")), {once: true});
      controller.abort();
    });
    const result = await readDocument({...input, signal: controller.signal}, {
      staticRead: async (_url, _kind, _mode, options) => phase === "static" ? pending(options!.signal!) : shell,
      browser: {read: async ({signal}) => pending(signal)}, now: () => 100});
    expect(seen?.aborted).toBe(true);
    expect(result).toMatchObject({code: "network_timeout"});
  });
  it("never returns article content from an unsafe final URL", async () => {
    expect(await readDocument(input, {staticRead: async () => ({...shell, body: article.html, finalUrl: "http://127.0.0.1/"}), browser: null, now: () => 100}))
      .toMatchObject({code: "unsafe_source"});
  });
  it("keeps cleanup uncertainty paused even when the caller also cancelled", async () => {
    const abort = new AbortController();
    expect(await readDocument({...input, signal: abort.signal}, {staticRead: async () => shell,
      browser: {read: async () => {abort.abort(); throw new BrowserUnavailableError(false);}}, now: () => 100}))
      .toMatchObject({code: "browser_backend_unavailable", recovery: "pause"});
  });
});

it("parses bounded delta and HTTP-date Retry-After without guessing malformed values", () => {
  expect(parseRetryAfter("30", 0)).toBe(30_000);
  expect(parseRetryAfter("Thu, 01 Jan 1970 00:01:00 GMT", 0)).toBe(60_000);
  expect(parseRetryAfter("9999999999", 0)).toBe(900_000);
  expect(parseRetryAfter("tomorrow", 0)).toBeNull();
});
