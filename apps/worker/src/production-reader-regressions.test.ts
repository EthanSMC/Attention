import {describe, expect, it, vi} from "vitest";
import {ReadResultSchema, readFailurePolicy} from "@attention/content-reader-contracts";
import {createApp} from "../../fetcher/src/index";
import {createFetcherDocumentLoader, createProductionHandlers} from "./production-handlers";
import type {ContentHandlerContext} from "./handlers";
import type {StructuredChatProvider} from "@attention/ai";

const context: ContentHandlerContext = {contentId: "00000000-0000-4000-8000-000000000001",
  source: "generic_web", outboundUrl: "https://example.com/article", title: null, author: null,
  publishedAt: null, signal: new AbortController().signal, requestRef: "request", attemptRef: "attempt"};
const secret = "synthetic-reader-secret-long-enough";
const env = {FETCHER_BASE_URL: "http://127.0.0.1:4100", FETCHER_SHARED_SECRET: secret};
function fixture(html: string, legacy = false, finalUrl = context.outboundUrl) {
  const app = createApp(secret, {browser: null, fetchOperation: async () => ({body: html, status: 200,
    finalUrl, redirects: [], contentType: "text/html"})});
  const completeJson = vi.fn(async (_input: Parameters<StructuredChatProvider["completeJson"]>[0]) => ({summary: "A grounded synthetic summary.", tags: ["fixture"]}));
  const handlers = createProductionHandlers({provider: {completeJson}, documentLoader: createFetcherDocumentLoader(env,
    async (url, init) => legacy && String(url).endsWith("/v1/read") ? new Response(null, {status: 404}) : app.request(String(url), init))});
  return {handlers, completeJson};
}

describe("reviewed production reader boundaries", () => {
  it("does not summarize an older reader's false success on an error URL", async () => {
    const response = ReadResultSchema.parse({
      schema_version: 1, request_ref: "request", attempt_ref: "attempt", outcome: "ready", source_kind: "xiaohongshu",
      final_public_url: "https://www.xiaohongshu.com/404", attempts: [{method: "static", duration_ms: 5}],
      evidence_kind: "article", metadata: {author: null, title: null, description: null, published_at: null},
      extraction_method: "readability", read_at: "2026-12-30T10:00:00.000Z", temporary_text: "假正文", truncated: false,
    });
    const completeJson = vi.fn();
    const handlers = createProductionHandlers({provider: {completeJson},
      documentLoader: createFetcherDocumentLoader(env, async () => Response.json(response))});
    await expect(handlers.summary({ ...context, source: "xiaohongshu", outboundUrl: "https://www.xiaohongshu.com/explore/abc123" }))
      .rejects.toMatchObject({code: "source_not_found"});
    expect(completeJson).not.toHaveBeenCalled();
  });
  it.each([false, true])("never sends a platform gate or a different note to the model (legacy=%s)", async legacy => {
    const wechat = "https://mp.weixin.qq.com/s/fixture";
    const xhs = "https://www.xiaohongshu.com/explore/abc123";
    for (const [source, outboundUrl, target, html, code] of [
      ["wechat_official_article", wechat, wechat, '<div class="weui-msg">环境异常，完成验证后继续</div>', "verification_required"],
      ["xiaohongshu", xhs, xhs, '<div class="login-modal">登录后查看完整笔记</div>', "login_required"],
      ["xiaohongshu", xhs, "https://www.xiaohongshu.com/404", "<main>其他推荐笔记</main>", "source_not_found"],
      ["xiaohongshu", xhs, xhs.replace("abc123", "other999"), "<main>其他推荐笔记</main>", "unsafe_source"],
    ] as const) {
      const {handlers, completeJson} = fixture(html + '<div id="detail-desc">这是另一篇笔记</div>', legacy, target);
      await expect(handlers.summary({ ...context, source, outboundUrl })).rejects.toMatchObject({ code });
      expect(completeJson).not.toHaveBeenCalled();
    }
  });

  it.each([false, true])("preserves WeChat caveats and reports the gap in long input (legacy=%s)", async legacy => {
    const outboundUrl = "https://mp.weixin.qq.com/s/fixture";
    const ctx = { ...context, source: "wechat_official_article", outboundUrl };
    const html = '<h1 id="activity-name">年度复盘</h1><a id="js_name">示例实验室</a><div id="js_content">' +
      "年初计划。" + "按季度抽检过往记录，核对每次测量结果。".repeat(900) + "年末更正：不包括海外样本。</div>" +
      '<div id="js_cmt_area">读者留言。</div>';
    const {handlers, completeJson} = fixture(html, legacy, outboundUrl);
    await expect(handlers.metadata(ctx)).resolves.toMatchObject({ title: "年度复盘", author: "示例实验室" });
    await handlers.summary(ctx);
    const payload = JSON.parse(completeJson.mock.calls[0]![0].user);
    expect(payload.evidenceBoundary.truncated).toBe(true);
    expect(payload.temporaryPageText).toMatch(/年初计划.*省略.*年末更正/su);
    expect(payload.temporaryPageText).not.toContain("读者留言");
    expect(payload.temporaryPageText.length).toBeLessThanOrEqual(12_000);
  });

  it.each([false, true])("keeps only the note caption and a clean provider URL (legacy=%s)", async legacy => {
    const outboundUrl = "https://www.xiaohongshu.com/explore/abc123?xsec_token=synthetic";
    const {handlers, completeJson} = fixture('<div id="detail-desc">周六徒步八公里。</div><div class="comments-container">评论</div>', legacy, outboundUrl);
    await handlers.summary({ ...context, source: "xiaohongshu", outboundUrl });
    const payload = completeJson.mock.calls[0]![0].user;
    expect(JSON.parse(payload).temporaryPageText).toBe("周六徒步八公里。");
    expect(payload).not.toMatch(/xsec_token|synthetic|评论/u);
  });
  it.each([
    ['<article><h1>Sign in to continue</h1><p>Please sign in to continue reading this article.</p><a href="/login">Sign in</a></article>', "login_required"],
    ['<article><h1>Subscribe to continue reading</h1><p>A subscription is required to read this article.</p><a href="/subscribe">Subscribe</a></article>', "access_denied"],
  ])("never sends a primary access gate to the provider", async (html, code) => {
    for (const legacy of [false, true]) {
      const {handlers, completeJson} = fixture(html, legacy);
      await expect(handlers.summary(context)).rejects.toMatchObject({code});
      expect(completeJson).not.toHaveBeenCalled();
    }
  });
  it.each([false, true])("keeps safe metadata parity across endpoints (shell=%s)", async shell => {
    const html = '<html><head><title>Verified metadata title</title><meta name="author" content="Writer"><meta property="article:published_time" content="2026-09-01T00:00:00.000Z"></head><body>' +
      (shell ? '<div id="app"></div><script src="/app.js"></script>' : '') + '</body></html>';
    const current = fixture(html), legacy = fixture(html, true);
    const expected = {title: "Verified metadata title", author: "Writer", publishedAt: new Date("2026-09-01T00:00:00.000Z")};
    expect(await current.handlers.metadata(context)).toMatchObject(expected);
    expect(await legacy.handlers.metadata(context)).toMatchObject(expected);
    for (const test of [current, legacy]) {
      await expect(test.handlers.summary(context)).rejects.toBeDefined();
      expect(test.completeJson).not.toHaveBeenCalled();
    }
  });
  it.each(["login_required", "verification_required", "access_denied", "unsafe_source", "content_ineligible"] as const)("does not trust typed failed %s metadata", async code => {
    const policy = readFailurePolicy(code);
    const read = ReadResultSchema.parse({schema_version: 1, request_ref: "request", attempt_ref: "attempt",
      outcome: "failed", code, scope: policy.scope, recovery: policy.recovery, retry_after_ms: null,
      attempts: [{method: "static", duration_ms: 1}], evidence_kind: "metadata_only",
      metadata: {title: "Gate title", author: "Gate author", description: null, published_at: "2026-09-01T00:00:00.000Z"}});
    const completeJson = vi.fn();
    const handlers = createProductionHandlers({provider: {completeJson}, documentLoader: createFetcherDocumentLoader(env, async () => Response.json(read))});
    expect(await handlers.metadata(context)).toMatchObject({title: "article", author: null, publishedAt: null});
    await expect(handlers.summary(context)).rejects.toMatchObject({code});
    expect(completeJson).not.toHaveBeenCalled();
  });
  it.each([false, true])("retains a provider-visible article boundary (truncated=%s)", async truncated => {
    const {handlers, completeJson} = fixture(`<article><p>${"Grounded sentence with concrete evidence. ".repeat(truncated ? 500 : 1)}</p></article>`);
    await expect(handlers.summary(context)).resolves.toMatchObject({status: "ready", tags: ["fixture"]});
    const call = completeJson.mock.calls[0]![0];
    expect(JSON.parse(call.user)).toMatchObject({evidenceBoundary: {kind: "article", truncated}});
    expect(call.system).toMatch(/supplied portion/u);
    expect(call.system).toMatch(/whole.document coverage/u);
  });
});
