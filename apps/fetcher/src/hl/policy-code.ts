import { z } from "zod";
import type { Observation } from "./program.js";

// The instruction and expression grammars are finite. There are no general
// JavaScript capabilities, arbitrary strings, interpolation, jumps or I/O.
export const roles = ["correction", "condition", "definition", "section", "measurement"] as const;
export const role = z.enum(roles);
export type Role = z.infer<typeof role>;
type Span = { start: number; end: number };
type Zone = "all" | "lead" | "middle" | "tail";
type Feature = "pos" | "spread" | "density" | "count" | "first" | "last" | "rare" | "edge";
interface Clause {
  role: Role | "any";
  zone: Zone;
  minimum: number;
  limit: number;
  width: number;
  terms: { feature: Feature; weight: number }[];
}

const line = /^when (correction|condition|definition|section|measurement|any) (all|lead|middle|tail) ([1-8]) take ([1-4]) width (64|96|128|160) score (.+)$/u;
const term = /^([+-]?[1-9])\*(pos|spread|density|count|first|last|rare|edge)$/u;

export function compile(source: string): Clause | null {
  if (source.length > 150 || /[^\x20-\x7e]/u.test(source)) return null;
  const m = line.exec(source);
  if (!m) return null;
  const recipe = m[6]!.split(/(?=[+-])/u);
  if (!recipe.length || recipe.length > 6 || recipe[0]!.startsWith("+")) return null;
  const terms: Clause["terms"] = [];
  for (const t of recipe) {
    const match = term.exec(t);
    if (!match || terms.some(e => e.feature === match[2])) return null;
    terms.push({ weight: Number(match[1]), feature: match[2] as Feature });
  }
  return { role: m[1] as Clause["role"], zone: m[2] as Zone,
    minimum: Number(m[3]), limit: Number(m[4]), width: Number(m[5]), terms };
}

const trimClause = /^trim (wxFooter|noteFooter) after (24|32|48|64)$/u;
export function mayTrim(code: string[], control: string, length: number) {
  return code.some(instruction => {
    const m = trimClause.exec(instruction);
    return m && m[1] === control && length >= Number(m[2]);
  });
}
export const policySource = z.array(z.string().max(150).refine(s => compile(s) !== null || trimClause.test(s)))
  .min(1).max(6).refine(rows => new Set(rows).size === rows.length);

export function selectExtra(code: string[], input: Observation, selected: Span[],
  include: (signal: Span, width: number) => void) {
  const { body, signals, ranges } = input;
  const max = Math.min(7, selected.length + 4);
  const points = signals.filter(s => !s.covered).sort((a, b) => a.start - b.start);
  const covered = (s: Span) => selected.some(t => s.start >= t.start && s.end <= t.end);
  const counts = new Map<string, number>();
  for (const s of points) counts.set(s.op, (counts.get(s.op) ?? 0) + 1);
  const distance = (s: Span, t: Span) => Math.max(0, s.start - t.end, t.start - s.end);
  for (const statement of code) {
    if (trimClause.test(statement)) continue;
    const rule = compile(statement);
    if (!rule) throw new Error("invalid_instruction");
    const pool = points.filter(s => {
      const fraction = s.start / body.length;
      const zone = fraction < 1/3 ? "lead" : fraction < 2/3 ? "middle" : "tail";
      return (rule.zone === "all" || zone === rule.zone) &&
        (rule.role === "any" || s.op === rule.role) && !covered(s);
    });
    if (pool.length < rule.minimum) continue;
    for (let k = 0; k < rule.limit && selected.length < max; k++) {
      let score = -Infinity;
      let best: Span | undefined;
      for (const [i, s] of pool.entries()) {
        if (covered(s)) continue;
        const pos = 100 * s.start / body.length;
        const count = counts.get(s.op)!;
        const features: Record<Feature, number> = {
          pos, count, first: i === 0 ? 100 : 0, last: i === pool.length - 1 ? 100 : 0,
          rare: 100 / count, edge: Math.abs(2 * pos - 100),
          spread: Math.min(...ranges.map(t => distance(s, t)), ...selected.map(t => distance(s, t))) * 100 / body.length,
          density: Number(i > 0 && distance(s, pool[i - 1]!) < 64) +
            Number(i + 1 < pool.length && distance(s, pool[i + 1]!) < 64),
        };
        const value = rule.terms.reduce((total, t) => total + t.weight * features[t.feature], 0);
        if (value > score) { best = s; score = value; }
      }
      if (!best) break;
      include(best, rule.width);
    }
  }
}
