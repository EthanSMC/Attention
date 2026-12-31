import type { DocumentEvidence } from "@attention/content-reader";
import type { Sample } from "./samples.js";

const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s\u200b]+/gu, " ").trim();

// Return marker indexes, never document text or metadata. A rejection loses
// every required marker, so refusing a difficult page cannot improve coverage.
export function score(sample: Sample, result: DocumentEvidence) {
  const text = result.kind === "article" ? normalize(result.text ?? "") : "";
  const matches = (marker: string) => text.includes(normalize(marker));
  return {
    status: result.code ?? result.kind,
    method: result.extractionMethod,
    length: result.text?.length ?? 0,
    truncated: result.truncated,
    required: sample.required.length,
    missing: sample.required.flatMap((marker, i) => matches(marker) ? [] : [i]),
    noise: sample.noise.flatMap((marker, i) => matches(marker) ? [i] : []),
  };
}

export type Score = ReturnType<typeof score>;

// Aggregate gains must never hide a lost paragraph or a newly leaked menu.
export function regressed(before: Score, after: Score): boolean {
  return before.status !== after.status ||
    after.missing.some(i => !before.missing.includes(i)) ||
    after.noise.some(i => !before.noise.includes(i));
}

export function summarize(scores: Score[]) {
  const articles = scores.filter(s => s.status === "article");
  return {
    pages: scores.length,
    articles: articles.length,
    complete: articles.filter(s => !s.missing.length && !s.noise.length).length,
    articlesMissingMarkers: articles.filter(s => s.missing.length).length,
    articlesWithNoise: articles.filter(s => s.noise.length).length,
    hits: scores.reduce((sum, s) => sum + s.required - s.missing.length, 0),
    required: scores.reduce((sum, s) => sum + s.required, 0),
    truncated: articles.filter(s => s.truncated).length,
  };
}
