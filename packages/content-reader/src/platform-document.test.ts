import { describe, expect, it } from "vitest";

import { classifyDocument, type ClassifyDocumentInput } from "./document-classifier";

const wechat = "https://mp.weixin.qq.com/s/Example";
const note = "https://www.xiaohongshu.com/explore/abc123";
const wxBody = '<div id="js_content"><section>早上去河边，水位比昨天低了两厘米。</section>' +
  '<section>十一点开始复测，<strong>下午三点</strong>收工。</section></div>';
const noteBody = '<div id="detail-desc"><span class="note-text">今天走了六公里🌧️<br>西门正在施工，建议从北门进。</span></div>';

function classify(url: string, html: string, fields: Partial<ClassifyDocumentInput> = {}) {
  return classifyDocument({
    finalUrl: url, html, status: 200,
    sourceKind: url.includes("weixin") ? "wechat_official_article" : "xiaohongshu", ...fields,
  });
}

describe("WeChat official articles", () => {
  it("reads a short section-based article and attributes the byline and time", () => {
    const result = classify(wechat, `<html><head><title>微信公众平台</title></head><body>
      <div id="img-content">
        <h1 id="activity-name">河边观察记录</h1>
        <div id="meta_content"><span id="js_author_name">李一</span><a id="js_name">自然笔记</a>
        <em id="publish_time">2026年09月12日 09:20</em></div>
        ${wxBody}<div id="js_cmt_area"><p>留言区内容</p></div>
      </div><div>微信扫一扫，关注作者</div></body></html>`);
    expect(result).toMatchObject({ kind: "article", title: "河边观察记录", author: "李一",
      publishedAt: new Date("2026-09-12T01:20:00Z"), extractionMethod: "semantic_html" });
    expect(result.text).toMatch(/水位.*?下午三点.*?收工/su);
    expect(result.text).not.toMatch(/微信|留言区|自然笔记|李一/u);
  });

  it("uses the account when no byline exists and keeps ordinary mentions of verification", () => {
    const result = classify("https://mp.weixin.qq.com/s?__biz=demo&mid=2&idx=1",
      '<h1 class="rich_media_title">安全验证的设计</h1><a id="js_name">研究小组</a>' +
      '<div class="rich_media_content"><p>遇到环境异常时，用户看到的是“完成验证”按钮。</p>' +
      '<div id="js_pc_qr_code">扫码关注</div><p hidden>隐藏测试</p></div>');
    expect(result).toMatchObject({ kind: "article", author: "研究小组", title: "安全验证的设计" });
    expect(result.text).toContain("完成验证");
    expect(result.text).not.toMatch(/扫码关注|隐藏测试/u);
  });

  it.each([
    ['<div class="weui-msg"><h2>环境异常</h2><p>当前环境异常，完成验证后即可继续访问。</p><a>去验证</a></div>', "verification_required"],
    ['<div class="page_msg"><h2>该内容已被发布者删除</h2></div>', "source_gone"],
    ['<h2 class="weui-msg__title">此内容因违规无法查看</h2>', "access_denied"],
    ['<div class="weui-msg">请在微信客户端打开链接</div>', "access_denied"],
    ['<div class="weui-msg">访问过于频繁，请稍后再试</div>', "rate_limited"],
    ['<div class="weui-msg">付费后可阅读全文</div>', "access_denied"],
  ])("stops at a platform notice even with article-shaped leftovers (%s)", (msg, code) => {
    const result = classify(wechat, msg + '<main><p>不应该送去摘要</p></main>' + wxBody);
    expect(result).toMatchObject({ kind: "blocked", code, text: null });
  });

  it("does not take hidden content or an article recommendation as the article", () => {
    const html = '<div style="visibility:hidden">' + wxBody + '</div><article>别人的文章</article>';
    expect(classify(wechat, html).text).toBeNull();
    expect(classify(wechat, '<div id="js_content"><p><img src="/poster.jpg" alt="图片"></p></div>')).toMatchObject({
      code: "evidence_insufficient", text: null,
    });
  });

  it("keeps table cells apart and removes line numbers without breaking inline words", () => {
    const result = classify(wechat, '<div id="js_content"><p>观<span>测</span>值</p>' +
      '<table><tr><td>气温</td><td>17</td></tr><tr><td>湿度</td><td>65%</td></tr></table>' +
      '<ul class="code-snippet__line-index"><li>101</li></ul><pre>read(sensor)</pre></div>');
    expect(result.text).toBe("观测值 气温 17 湿度 65% read(sensor)");
  });

  it("distinguishes a hidden shell from an actual verification page", () => {
    const html = '<script>const text = "当前环境异常"</script><div hidden class="weui-msg">请先登录</div>' +
      '<div id="js_content" style="visibility:hidden!important">还没显示</div>';
    expect(classify(wechat, html)).toMatchObject({ code: "render_required", text: null });
  });

  it("does not infer a publication time from invalid or relative dates", () => {
    for (const date of ["2026-02-31 08:35", "刚刚", "昨天", "12-30", "编辑于 2026-01-04"]) {
      expect(classify(wechat, '<em id="publish_time">' + date + "</em>" + wxBody).publishedAt).toBeNull();
    }
  });
});

describe("Xiaohongshu notes", () => {
  it.each(["/explore/abc123", "/discovery/item/abc123"])("keeps the author's caption, not comments or controls, on %s", path => {
    const url = "https://www.xiaohongshu.com" + path;
    const result = classify(url, `<div id="noteContainer" data-note-id="abc123">
      <div class="author-wrapper"><div class="info"><span class="name">小杉</span></div><button>关注</button></div>
      <div class="note-content"><div id="detail-title">公园散步</div>${noteBody}</div>
      <div class="bottom-container"><span class="date">2026-10-15</span></div>
      <div class="comments-container"><span class="name">路人</span><span class="note-text">路人的评论</span></div></div>`);
    expect(result).toMatchObject({ kind: "article", title: "公园散步", author: "小杉", extractionMethod: "semantic_html" });
    expect(result.text).toMatch(/六公里🌧️.*北门进/su);
    expect(result.text).not.toMatch(/评论|关注|路人|公园散步/u);
  });

  it("handles a mobile note, strips nested controls and retains visible topics", () => {
    const html = '<div class="note-content"><h1 class="title">野外记录</h1><div class="desc">' +
      '路边新长出了一簇小蘑菇。<a class="tag">#城市观察</a><button>展开</button>' +
      '<span aria-hidden="true">隐藏文字</span></div></div>';
    const result = classify(note, html);
    expect(result).toMatchObject({ kind: "article", title: "野外记录" });
    expect(result.text).toBe("路边新长出了一簇小蘑菇。#城市观察");
  });

  it("keeps a note inside a desktop interaction container and ignores another user's caption", () => {
    const result = classify(note, `<div class="note-detail-mask">
      <div class="author-wrapper"><span class="username">雁南</span></div>
      <div class="interaction-container"><div class="note-scroller">
        <div class="note-content">${noteBody}<div class="bottom-container">
          <span class="date">编辑于 12-09 海南</span></div></div>
        <div class="comments-container"><div id="detail-desc">评论者的补充</div></div>
      </div></div></div>`);
    expect(result).toMatchObject({ kind: "article", author: "雁南", publishedAt: null });
    expect(result.text).toContain("西门正在施工");
    expect(result.text).not.toContain("评论者");
  });

  it.each([
    ['<div class="login-container">登录后查看完整笔记</div>', "login_required"],
    ['<div class="verify-mask">请完成安全验证</div>', "verification_required"],
    ['<div class="error-msg">笔记已被删除</div>', "source_gone"],
    ['<div class="error-msg">当前笔记暂时无法浏览</div>', "access_denied"],
  ])("never summarizes preview text behind a platform gate (%s)", (gate, code) => {
    expect(classify(note, gate + noteBody)).toMatchObject({ kind: "blocked", code, text: null });
  });

  it("distinguishes redirects from actual notes even with HTTP 200", () => {
    for (const [path, code] of [["/404", "source_not_found"], ["/website-login/captcha", "verification_required"],
      ["/login", "login_required"], ["/explore", "source_not_found"]]) {
      expect(classify("https://www.xiaohongshu.com" + path, "<main>推荐笔记</main>"))
        .toMatchObject({ kind: "blocked", code, text: null });
    }
  });

  it("does not guess between notes or promote the feed, a teaser or script state", () => {
    for (const html of [
      '<main><meta name="description" content="这是预览"><div class="comments-container"><span class="note-text">评论</span></div></main>',
      '<main><p>推荐内容</p><script>window.__INITIAL_STATE__={"desc":"私密"}</script></main>',
      '<div data-note-id="def456">' + noteBody + '</div>',
      noteBody + noteBody,
      '<meta property="og:description" content="一段简介"><div id="detail-desc"><img src="/image.jpg"></div>',
    ]) expect(classify(note, html).text).toBeNull();
  });

  it("does not misread a legitimate note discussing login or an unrelated sign-in button", () => {
    const result = classify(note, '<header><button>登录</button></header><div class="note-detail-mask" role="dialog">' +
      '<div id="detail-desc">登录后查看完整笔记，这样的提示是否清晰？今天比较了三种界面设计。</div></div>');
    expect(result.kind).toBe("article");
  });

  it("rejects a conflicting canonical note without following it", () => {
    const wrong = '<link rel="canonical" href="https://www.xiaohongshu.com/explore/other123">';
    expect(classify(note, wrong + noteBody)).toMatchObject({ code: "unsafe_source", text: null });
    const same = '<link rel="canonical" href="/discovery/item/abc123">';
    expect(classify(note, same + noteBody).kind).toBe("article");
  });

  it.each(["1 / 8", "[图片]", "点击查看大图", "#旅行 #记录", "🌄"])("does not summarize a caption placeholder (%s)", value => {
    expect(classify(note, '<div id="detail-desc">' + value + "</div>"))
      .toMatchObject({ text: null, code: "evidence_insufficient" });
  });

  it("excludes invisible title fragments, scripts and labels inside the author field", () => {
    const html = '<div id="detail-title">山林<span hidden>隐藏标题</span><script>bad()</script></div>' +
      '<div class="author-wrapper"><span class="username">例子<button>关注</button></span></div>';
    expect(classify(note, html + noteBody)).toMatchObject({ title: "山林", author: "例子" });
  });
});

describe("source boundaries", () => {
  it.each([
    [wechat, '<div id="js_content">请在微信客户端打开链接</div>', "access_denied"],
    [note, '<div id="detail-desc">登录后查看完整笔记</div>', "login_required"],
    [note, noteBody + '<div class="login-mask">登录后查看完整笔记</div>', "login_required"],
  ])("recognizes a gate in or beside the caption: %s %s", (url, html, code) => {
    expect(classify(url, html)).toMatchObject({ kind: "blocked", text: null, code });
  });
  it("never transfers trust to a matching selector on an unrelated domain", () => {
    expect(classify("https://mp.weixin.qq.com.example.org/s/Example", wxBody).text).toBeNull();
    expect(classify("https://www.xiaohongshu.com.example.org/explore/abc123", noteBody).text).toBeNull();
    expect(classify("https://example.org/", noteBody, { sourceKind: "generic_web" }).kind).not.toBe("article");
  });

  it("keeps the original HTTP refusal ahead of platform evidence", () => {
    expect(classify(note, noteBody, { status: 403 })).toMatchObject({ kind: "blocked", code: "access_denied", text: null });
    expect(classify(wechat, wxBody, { status: 429 })).toMatchObject({ kind: "blocked", code: "rate_limited", text: null });
  });
});
