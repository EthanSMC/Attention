import { createHash } from "node:crypto";
import { z } from "zod";
import { mayTrim, policySource, selectExtra } from "./policy-code.js";
import { MAX_DOCUMENT_TEXT, OMISSION, type EvidenceWindows } from "@attention/content-reader";

// A policy is a small, ordered program, not executable JS or model-supplied
// selectors. It can operate only on a body already admitted by the reader.
export const operations = ["correction", "condition", "definition", "section", "measurement", "wxFooter", "noteFooter"] as const;
export const operation = z.enum(operations);
export type Operation = z.infer<typeof operation>;
export const programSchema = z.object({
  ops: z.array(operation).max(7).refine(ops => new Set(ops).size === ops.length),
  context: z.union([z.literal(96), z.literal(160), z.literal(240)]),
  picks: z.number().int().min(1).max(4),
  code: policySource.optional(),
}).strict().refine(p => !p.code || p.ops.length > 0);
export type Program = z.infer<typeof programSchema>;
export const baseline: Program = { ops: [], context: 160, picks: 2 };
export const laneSchema = z.enum(["wechat_official_article", "xiaohongshu", "generic_web"]);
export type Lane = z.infer<typeof laneSchema>;
export function version(p: Program): string {
  const id = p.ops.length ? p.ops.join(".") + "-" + p.context + "-" + p.picks : "baseline";
  return p.code ? id + "-" + createHash("sha256").update(p.code.join("\n")).digest("hex").slice(0, 16) : id;
}

interface Span { start: number; end: number }
interface Signal extends Span { op: Operation; covered: boolean }
export interface Observation {
  body: string;
  original: string;
  ranges: readonly Span[];
  signals: Signal[];
  footer: { op: Operation; length: number; composite?: boolean } | null;
}

const patterns = {
  correction: /更正|勘误|修正为|撤回|重要更新|特别声明/gu,
  condition: /仅适用于|不适用于|除非|不包括|前提条件|限制条件|例外情形|局限性/gu,
  definition: /定义为|是指|指的是|基本原理|工作原理|使用方法|核心概念/gu,
  section: /第[一二三四五六七八九十百零〇\d]{1,7}[章节篇部分]|[（(][一二三四五六七八九十]{1,3}[）)]|[一二三四五六七八九十]{1,3}、/gu,
  measurement: /[0-9]{1,9}(?:\.[0-9]{1,4})?(?:[%％]|公里|千米|毫秒|万元|万例|亿元|万人|百分点)/gu,
};

const graphemes = new Intl.Segmenter("zh", { granularity: "grapheme" });
const covers = (s: Span, spans: readonly Span[]) => spans.some(r => r.start <= s.start && r.end >= s.end);

export function observe(lane: Lane, original: string, source?: EvidenceWindows): Observation {
  const body = source?.text ?? original;
  const ranges = source?.ranges ?? [{ start: 0, end: original.length }];
  const signals: Signal[] = [];
  if (source) {
    for (const op of Object.keys(patterns) as (keyof typeof patterns)[]) {
      // Bound repetitive menus and repeated keyword spam independently.
      let count = 0;
      for (const m of body.matchAll(patterns[op])) {
        if (++count > 64) break;
        const span = { start: Math.max(0, m.index - 8), end: Math.min(body.length, m.index + m[0].length + 18) };
        signals.push({ op, ...span, covered: covers(span, ranges) });
      }
    }
  }
  let footer: Observation["footer"] = null;
  // Whole, trailing UI signatures only. No substring replacement inside prose.
  if (!source && original.length >= 36) {
    const composite = lane === "wechat_official_article"
      ? / 微信扫一扫[，, ]?关注该公众号 阅读原文$/u.exec(original)
      : lane === "xiaohongshu" ? / 打开小红书(?:APP| App) 查看更多笔记 去看看$/u.exec(original) : null;
    const match = composite ?? (lane === "wechat_official_article" ? / 微信扫一扫[，, ]?关注该公众号$/u.exec(original)
      : lane === "xiaohongshu" ? / 打开小红书APP 查看更多笔记$/u.exec(original) : null);
    if (match && match.index >= 24 && /[。！？]$/u.test(original.slice(0, match.index))) {
      footer = { op: lane === "xiaohongshu" ? "noteFooter" : "wxFooter",
        length: match[0].length, composite: Boolean(composite) };
    }
  }
  return { body, original, ranges, signals, footer };
}

export interface Selection {
  text: string;
  rescued: number;
  lost: number;
  removedFooter: boolean;
  saved: number[];
}

export function execute(program: Program, input: Observation, trace?: (spans: readonly Span[]) => void): Selection {
  const { body, original, ranges, signals, footer } = input;
  const unchanged: Selection = { text: original, rescued: 0, lost: 0, removedFooter: false, saved: [] };
  if (footer && (footer.composite ? mayTrim(program.code ?? [], footer.op, original.length - footer.length)
    : program.ops.includes(footer.op))) {
    return { ...unchanged, text: original.slice(0, -footer.length), removedFooter: true, rescued: 1, saved: [-1] };
  }
  if (!program.ops.length || ranges.length < 3 || !signals.some(s => !s.covered)) return unchanged;

  const additions: Span[] = [];
  const segments = graphemes.segment(body);
  const floor = (index: number) => segments.containing(Math.max(0, index))?.index ?? body.length;
  const ceil = (index: number) => {
    const unit = segments.containing(index - 1);
    return unit ? unit.index + unit.segment.length : 0;
  };
  const include = (signal: Span, width: number) => {
    const start = floor(signal.start - Math.floor(width / 3));
    const end = ceil(Math.min(body.length, signal.end + Math.ceil(2 * width / 3)));
    additions.push({ start, end });
  };
  for (const op of program.ops) {
    for (const signal of signals) {
      if (signal.op !== op || signal.covered || covers(signal, additions)) continue;
      include(signal, program.context);
      break;
    }
    if (additions.length === program.picks) break;
  }
  if (program.code) selectExtra(program.code, input, additions, include);
  if (!additions.length) return unchanged;
  // Pay for the extra passages by shortening internal edges. The head,
  // center of each original window, and ending remain protected.
  const cost = additions.reduce((sum, s) => sum + s.end - s.start + OMISSION.length, 0);
  const inset = Math.ceil(cost / (2 * (ranges.length - 1)));
  const spans = ranges.map((s, i) => ({
    start: i === 0 ? 0 : ceil(s.start + inset),
    end: i === ranges.length - 1 ? body.length : floor(s.end - inset),
  }));
  // A uniform cut can discard the very kind of evidence we are trying to
  // recover. In that case move the cut to slack on another edge instead.
  const protectedSpans = signals.filter(s => s.covered);
  if (protectedSpans.some(s => !covers(s, spans))) {
    const adjusted = ranges.map(s => ({ ...s }));
    const edges: { index: number; left: boolean; room: number }[] = [];
    for (const [index, r] of ranges.entries()) {
      const keep = protectedSpans.filter(s => covers(s, [r]));
      const center = (r.start + r.end) / 2;
      const left = Math.min(center - 150, ...keep.map(s => s.start));
      const right = Math.max(center + 150, ...keep.map(s => s.end));
      if (index !== 0) edges.push({ index, left: true, room: Math.max(0, floor(left) - r.start) });
      if (index + 1 < ranges.length) edges.push({ index, left: false, room: Math.max(0, r.end - ceil(right)) });
    }
    let remaining = cost;
    edges.sort((a, b) => a.room - b.room);
    for (const [i, edge] of edges.entries()) {
      if (remaining <= 0) break;
      const cut = Math.min(edge.room, Math.ceil(remaining / (edges.length - i)));
      if (!cut) continue;
      const span = adjusted[edge.index]!;
      if (edge.left) {
        const start = ceil(span.start + cut);
        remaining -= start - span.start;
        span.start = start;
      } else {
        const end = floor(span.end - cut);
        remaining -= span.end - end;
        span.end = end;
      }
    }
    if (remaining <= 0) spans.splice(0, spans.length, ...adjusted);
  }
  if (spans.some((s, i) => {
    const r = ranges[i]!;
    const middle = (r.start + r.end) / 2;
    return s.start > middle - 100 || s.end < middle + 100;
  })) return unchanged;

  const merged: Span[] = [];
  for (const s of spans.concat(additions).sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && last.end >= s.start) last.end = Math.max(last.end, s.end);
    else merged.push(s);
  }
  const text = merged.map(s => body.slice(s.start, s.end).trim()).join(OMISSION);
  if (!text || text.length > MAX_DOCUMENT_TEXT || text.length < original.length * 0.9) return unchanged;
  const lost = signals.filter(s => s.covered && !covers(s, merged)).length;
  const saved = signals.flatMap((s, i) => !s.covered && covers(s, merged) ? [i] : []);
  trace?.(merged);
  return { text, lost, rescued: saved.length, removedFooter: false, saved };
}
