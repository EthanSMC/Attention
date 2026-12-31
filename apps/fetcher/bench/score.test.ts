import { describe, expect, it } from "vitest";

import { classifyDocument } from "@attention/content-reader";
import { samples, type Sample } from "./samples.js";
import { regressed, score, summarize } from "./score.js";

const sample: Sample = {
  id: "fixture", split: "development", url: "https://example.org/",
  required: ["methods", "findings"], noise: ["other reports"],
};
const evaluate = (html: string) => score(sample, classifyDocument({
  html, finalUrl: sample.url, sourceKind: "generic_web", status: 200,
}));

describe("reader benchmark", () => {
  it("keeps the pilot sites separate and labels unambiguous", () => {
    const hosts = new Map<string, string>();
    expect(new Set(samples.map(s => s.id)).size).toBe(samples.length);
    expect(samples.length).toBeGreaterThanOrEqual(50);
    for (const s of samples) {
      const url = new URL(s.url);
      expect(url.protocol).toBe("https:");
      expect(url.search + url.hash + url.username + url.password).toBe("");
      expect(hosts.get(url.hostname) ?? s.split).toBe(s.split);
      hosts.set(url.hostname, s.split);
      const labels = [...s.required, ...s.noise].map(label => label.trim().toLowerCase());
      expect(new Set(labels).size).toBe(labels.length);
      expect(labels).not.toContain("");
      expect(s.required.length).toBeGreaterThan(0);
    }
    expect(new Set(hosts.values())).toEqual(new Set(["development", "holdout", "chinese"]));
  });

  it("detects swapped omissions, added noise and a dropped page even when aggregate counts hide them", () => {
    const first = evaluate("<article><p>Methods</p></article>");
    const other = evaluate("<article><p>Findings</p></article>");
    const mixed = evaluate("<article><p>Methods and findings. Other reports.</p></article>");
    const denied = evaluate('<form action="/login"><input type="password"></form>');
    expect(regressed(first, other)).toBe(true);
    expect(regressed(first, mixed)).toBe(true);
    expect(regressed(first, denied)).toBe(true);
    expect(summarize([first, mixed, denied])).toMatchObject({
      pages: 3, articles: 2, complete: 0, articlesMissingMarkers: 1,
      articlesWithNoise: 1, hits: 3, required: 6,
    });
  });

  it("reports indexes and counts without storing content", () => {
    const full = evaluate("<article><p>Ｍethods and findings. Unpublished draft.</p></article>");
    expect(summarize([full])).toMatchObject({ complete: 1, hits: 2, required: 2 });
    expect(JSON.stringify(full)).not.toContain("Unpublished");
  });
});
