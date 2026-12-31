import { describe, expect, it } from "vitest";

import { classifyDocument } from "./document-classifier";
import { extractDocument } from "./document-extractor";

const text = (n: number) => "这一段记录了不同地区的观测结果，保留原始计量单位和实验过程。".repeat(n);
const long = "开篇提问。" + text(250) + "中段证据。" + text(250) + "末尾纠正：前文结论只适用于第一组。";
const generic = { sourceKind: "generic_web", finalUrl: "https://example.org/article", status: 200 } as const;

describe("long Chinese evidence", () => {
  it("keeps a short section heading when a surrounding edit link dominates its block", () => {
    const paragraph = "<p>" + text(14) + "</p>";
    const heading = '<div class="mw-heading"><h2>平原河道</h2>' +
      '<span class="mw-editsection">[<a href="/edit">编辑</a>]</span></div>';
    const result = classifyDocument({ ...generic, html: "<main><article>" + paragraph + heading + paragraph + "</article></main>" });
    expect(result.text).toContain("平原河道");
    expect(result.text).not.toContain("编辑");
  });

  it("reserves lead-in context while keeping the middle centered", () => {
    const body = "观察。".repeat(1400) + "补充定义。" + "对照。".repeat(1100) +
      "实验记录。" + "重复。".repeat(2500) + "最后说明。";
    const result = extractDocument("<article><p>" + body + "</p></article>");
    expect(result.text).toMatch(/补充定义。.*省略.*实验记录。.*省略.*最后说明。$/su);
  });

  it.each([
    ["generic", generic.finalUrl, "generic_web", "<article><p>" + long + "</p></article>"],
    ["official", "https://mp.weixin.qq.com/s/long", "wechat_official_article", '<div id="js_content">' + long + "</div>"],
    ["note", "https://www.xiaohongshu.com/explore/123abc", "xiaohongshu", '<div id="detail-desc">' + long + "</div>"],
    ["structured", generic.finalUrl, "generic_web",
      '<script type="application/ld+json">' + JSON.stringify({ "@type": "Article", articleBody: long }) + "</script>"],
  ] as const)("keeps separated, ordered excerpts from the beginning, middle and end (%s)", (_, finalUrl, sourceKind, html) => {
    const r = classifyDocument({ html, finalUrl, sourceKind, status: 200 });
    expect(r).toMatchObject({ kind: "article", truncated: true });
    expect(r.text).toMatch(/开篇提问.*省略.*中段证据.*省略.*末尾纠正.*第一组。$/su);
    expect(r.text!.length).toBeGreaterThan(11_000);
    expect(r.text!.length).toBeLessThanOrEqual(12_000);
  });

  it("does not fabricate or reorder sentence fragments around omissions", () => {
    const rows = Array.from({ length: 2_000 }, (_, i) => "测站编号" + i + "在上午八点开始记录。");
    const body = rows.join("");
    const result = extractDocument("<article><p>" + body + "</p></article>").text!;
    const pieces = result.split("\n[…中间内容省略…]\n");
    expect(pieces.length).toBeGreaterThanOrEqual(3);
    let cursor = 0;
    for (const piece of pieces) {
      expect(piece).toMatch(/^测站编号.*记录。$/u);
      const at = body.indexOf(piece, cursor);
      expect(at).toBeGreaterThanOrEqual(cursor);
      cursor = at + piece.length;
    }
    expect(cursor).toBe(body.length);
  });

  it.each([11999, 12000, 12001, 12500, 60001])("keeps the %i-unit boundary honest with no split emoji", n => {
    const body = "夏🏞️".repeat(Math.floor((n - 1) / 4)) + "秋".repeat((n - 1) % 4) + "终";
    const result = classifyDocument({ ...generic, html: "<article><p>" + body + "</p></article>" });
    expect(result.kind).toBe("article");
    expect(result.truncated).toBe(n > 12000);
    expect(result.text!.length).toBeLessThanOrEqual(12_000);
    expect(result.text).not.toMatch(/[\ud800-\udfff]/u);
    if (n <= 12000) expect(result.text).toBe(body);
    else expect(result.text).toMatch(/省略.*终$/su);
  });

  it("keeps the complete leading window on English text", () => {
    const body = "A useful observation was measured twice. ".repeat(600);
    const result = classifyDocument({ ...generic, html: "<article><p>" + body + "</p></article>" });
    expect(result.text).toBe(body.slice(0, 12000));
    expect(result.truncated).toBe(true);
  });

  it("uses a Chinese language hint for mixed prose and code without changing Japanese pages", () => {
    const body = "示例：const result = get(); ".repeat(620) + "结尾修订。";
    const html = (lang: string) => '<html lang="' + lang + '"><body><article><p>' + body + "</p></article></body></html>";
    expect(extractDocument(html("zh-CN")).text).toMatch(/省略.*结尾修订。$/su);
    expect(extractDocument(html("ja")).text).toBe(body.slice(0, 12000));
  });
});
