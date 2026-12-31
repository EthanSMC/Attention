import { describe, expect, it } from "vitest";

import { classifyDocument } from "./document-classifier";

// A grid of linked reference sections followed by a list of unrelated updates.
// The trailing "More" links are paragraph matches, but do not prove coverage.
const headings = ["Overview", "Methods", "Findings", "Discussion"];
const sections = headings.map((heading, index) => `<div class="panel">
  <h2>${heading}</h2>
  <p>Field record ${index}. We measured rainfall at two bridges along the river valley.
    The team compared the observations with the previous year and checked the dates with a nearby weather station.</p>
  <ul>${'<li><a href="/info">Other reports in this region</a></li>'.repeat(5)}</ul>
</div>`).join("");

function notice(kind: string) {
  return `<div><h2>Recent ${kind}</h2><p><a href="/all">More ${kind}</a></p>
    <ul>${"<li>Road closures and diversions for this weekend. See the latest travel bulletin.</li>".repeat(4)}</ul></div>`;
}

function page(content: string) {
  return `<html><head><title>Research notes</title></head><body>
    <div>Enable JavaScript for the interactive map. Adjust your preferences using this menu.</div>
    <section role="main">${content}<div class="article">${notice("news")}${notice("events")}</div></section>
  </body></html>`;
}

function read(html: string) {
  return classifyDocument({ html, finalUrl: "https://example.org/", sourceKind: "generic_web", status: 200 });
}

describe("sectioned main content", () => {
  it("recovers omitted prose in order without menus, notices or hidden sections", () => {
    const hidden = sections.replaceAll("Field record", "Private record");
    const result = read(page(`<div hidden>${hidden}</div>${sections}`));
    expect(result).toMatchObject({ kind: "article", extractionMethod: "semantic_html", truncated: false });
    expect(result.text?.match(/Field record \d/gu)).toEqual(headings.map((_, i) => `Field record ${i}`));
    for (const heading of headings) expect(result.text).toContain(heading);
    expect(result.text).not.toMatch(/Other reports|Recent news|Road closures|JavaScript|Private record/u);
  });

  it("preserves an already selected technical article, including its code", () => {
    const article = `<article><h1>Gauge calibration</h1>
      <p>${"Compare the values with the reference gauge before using the result. ".repeat(12)}</p>
      <pre><code>calibrate(sensor)</code></pre></article>`;
    const result = read(page(article + sections));
    expect(result.extractionMethod).toBe("readability");
    expect(result.text).toContain("calibrate(sensor)");
  });

  it("does not treat a list of links as recovered prose", () => {
    const links = sections.replaceAll("<p>", '<p><a href="/more">').replaceAll("</p>", "</a></p>");
    expect(read(page(links)).extractionMethod).not.toBe("semantic_html");
  });

  it("keeps short follow-up paragraphs and the extraction length boundary", () => {
    const content = sections.replaceAll("</p>", "</p><p>Confidence was low.</p>");
    expect(read(page(content)).text?.match(/Confidence was low/gu)).toHaveLength(4);
    const long = read(page(sections.repeat(18)));
    expect(long).toMatchObject({ truncated: true, extractionMethod: "semantic_html" });
    expect(long.text).toHaveLength(12_000);
  });

  it("leaves an ambiguous main or a single suggested section alone", () => {
    const extra = page(sections).replace("</body>", "<main><p>Other report</p></main></body>");
    expect(read(extra).extractionMethod).toBe("readability");
    expect(read(page(sections.slice(0, sections.indexOf("</div>") + 6))).extractionMethod).toBe("readability");
  });

  it("does not resolve a structured/visible conflict by changing candidates", () => {
    const json = JSON.stringify({ "@type": "Article", articleBody:
      "Competing statements about computer system architecture and caching strategies." });
    const html = page(sections).replace("</head>", `<script type="application/ld+json">${json}</script></head>`);
    expect(read(html)).toMatchObject({ code: "evidence_insufficient", text: null });
  });

  it.each([
    ['<form action="/login"><input type="password"></form>', "login_required"],
    ['<form id="challenge-form"></form>', "verification_required"],
    ['<h1>订阅后阅读</h1><a href="/subscribe">订阅</a>', "access_denied"],
  ])("keeps a primary access gate in force (%s)", (gate, code) => {
    expect(read(page(gate + sections))).toMatchObject({ kind: "blocked", text: null, code });
  });
});

describe("partially retained articles", () => {
  const part = (name: string) => `<div class="section"><h2>${name}</h2>
    <p>We inspected each instrument at dawn. In the afternoon we recorded the location and compared readings over time.</p>
    <p>All observations were checked against written records from a different station before publication.</p></div>`;
  const middle = `<div class="section"><h2>Measurement</h2>
    <p><a href="/equipment">An automatic rainfall gauge</a> measured hourly changes in the valley and sent the data to the team.</p>
    <p><a href="/readings">The morning observations</a> were then checked against written records from a different station.</p></div>`;
  const report = (block: string) => `<main><article><header><h1>Field notes</h1></header>
    <p>How we measured rainfall and compared by location.</p>
    ${part("Installation")}${block}${part("Interpretation")}${part("Results")}
  </article></main>`;

  it("restores an omitted explanatory section with inline links in its original position", () => {
    const result = read(report(middle));
    expect(result.text).toMatch(/Installation.*Measurement.*automatic rainfall gauge.*Interpretation.*Results/u);
    expect(result.extractionMethod).toBe("semantic_html");
  });

  it("does not restore a menu, a complementary block or an advertisement", () => {
    for (const block of [
      middle.replace('class="section"', 'role="complementary"'),
      middle.replace('class="section"', 'class="promo"'),
      '<div class="section"><h2>Measurement</h2><p><a href="/home">More news and links to regional reports, events, and other projects</a></p></div>',
    ]) {
      expect(read(report(block)).text).not.toContain("Measurement");
    }
  });
});
