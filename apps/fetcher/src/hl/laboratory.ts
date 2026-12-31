import { z } from "zod";
import { policySource, role, roles, type Role } from "./policy-code.js";
import { baseline, execute, observe, version, type Lane, type Program } from "./program.js";
import { publicAudit } from "./landmarks.js";
import { compare, deck, evaluate, explore, type Case, type Replay, type Faults } from "./trials.js";

// An agent can define synthetic counterexamples, never their answer key.
// All injected landmarks are required. Generated probes cannot award dev gain.
export const testShape = z.object({
  blocks: z.number().int().min(28).max(72),
  points: z.array(z.tuple([role, z.number().int().min(1).max(99)])).min(2).max(5),
}).strict().refine(t => t.points.every(([, p], i) => i === 0 || p - t.points[i - 1]![1] >= 3));
export type Probe = z.infer<typeof testShape>;
export const edits = z.object({
  patches: z.array(z.object({
    code: policySource,
    test: testShape,
  }).strict()).min(1).max(4),
}).strict();
export type Patch = z.infer<typeof edits>["patches"][number];

function shortCases(lane: Lane, audit: boolean): Case[] {
  if (lane === "generic_web") return [];
  const footer = lane === "wechat_official_article"
    ? (audit ? "微信扫一扫 关注该公众号 阅读原文" : "微信扫一扫，关注该公众号 阅读原文")
    : (audit ? "打开小红书 App 查看更多笔记 去看看" : "打开小红书APP 查看更多笔记 去看看");
  const article = audit ? "从公园东门出发到湿地入口需要四十分钟。上午的栈道十分湿滑，请沿指示牌绕行。"
    : "今天去新馆参加了一个版画展览。需要在前一天通过场馆的官方预约渠道报名，入场时请记得带证件。";
  const quote = article + " 作者原话是“" + footer + "”，这里讲的是排版。";
  const example = "本次演示的操作步骤为 " + footer;
  return [
    { id: "control", input: observe(lane, article + " " + footer), keep: [article], reject: [footer] },
    { id: "quoted-control", input: observe(lane, quote), keep: [quote], reject: [] },
    { id: "short-control", input: observe(lane, example), keep: [example], reject: [] },
  ];
}

function scenarios(lane: Lane, audit: boolean): Replay[] {
  const primary: Role = lane === "wechat_official_article" ? "correction" :
    lane === "xiaohongshu" ? "condition" : "section";
  // Different positions, lengths and wording between the two populations.
  const offsets = audit ? [9, 42, 58, 91] : [16, 35, 65, 84];
  const size = audit ? 51 : 37;
  return [...roles.map((op, i): Replay => ({
    blocks: size + 2 * i,
    points: offsets.slice(0, i % 2 ? 3 : 4).map(at => [op, at]),
  })), {
    blocks: size + 6,
    points: offsets.map((at, i) => [i === 1 ? "definition" : primary, at]),
  }, {
    blocks: size + 11,
    points: offsets.map((at, i) => [i % 2 ? primary : "measurement", at]),
  }];
}

function traces(cases: Case[], program: Program) {
  return cases.flatMap(item => {
    const chosen = execute(program, item.input);
    const events = item.input.signals.map((s, i) => ({
      op: s.op, percent: Math.round(100 * s.start / item.input.body.length),
      state: s.covered ? "already" : chosen.saved.includes(i) ? "saved" : "missed",
    }));
    return events.some(e => e.state === "missed") ? [{ id: item.id, events: events.slice(0, 8) }] : [];
  }).slice(0, 10);
}

export interface Assessment {
  patch: Patch;
  id: string;
  gain: number;
  broken: number;
  publicLosses: number;
  remaining: number;
  testFixed: number;
  testRemaining: number;
  removed: number;
  eligible: boolean;
  failures: string[];
}

function testsFor(lane: Lane, probes: Probe[]) {
  return deck(lane, "development", probes)
    .filter(t => t.id.startsWith("geometry-")).map(t => ({ ...t, id: "agent-" + t.id }));
}

function noLeaks(cases: Case[], program: Program) {
  // An independent source check supplements the interpreter's own bounds.
  for (const row of cases) {
    const result = execute(program, row.input);
    if (result.lost || result.text.length > 12_000 || !result.text.length) return false;
    let cursor = 0;
    for (const part of result.text.split("\n[…中间内容省略…]\n")) {
      const start = row.input.body.indexOf(part, cursor);
      if (!part || start < cursor) return false;
      cursor = start + part.length;
    }
  }
  return true;
}

export class Laboratory {
  readonly seed: Program;
  readonly dev: Case[];
  readonly feedback: ReturnType<typeof traces>;
  readonly reference: Set<string>;
  private readonly archive: Case[];
  private readonly held: Replay[];
  private audited = false;

  constructor(private lane: Lane, private active: Program, incumbent: Program | null,
    memory: Replay[], faults: Faults, tests: Probe[], private rejected: string[]) {
    this.seed = incumbent ?? (active.ops.length ? active :
      explore(lane, baseline, faults, rejected).winner ?? baseline);
    const train = memory.filter((_, i) => i % 3 !== 2);
    this.held = memory.filter((_, i) => i % 3 === 2);
    this.dev = [...deck(lane, "development", [...scenarios(lane, false), ...train]), ...shortCases(lane, false)];
    this.archive = testsFor(lane, tests);
    this.reference = evaluate(this.dev, this.seed);
    this.feedback = traces(this.dev, this.seed);
  }

  program(patch: Patch): Program {
    return { ...this.seed, code: patch.code };
  }

  assess(patch: Patch): Assessment {
    if (this.audited) throw new Error("sealed_experiment");
    const program = this.program(patch);
    const id = version(program);
    const after = evaluate(this.dev, program);
    const dev = compare(this.reference, after);
    const test = testsFor(this.lane, [patch.test]);
    const challenge = compare(evaluate(test, this.seed), evaluate(test, program));
    const regressions = evaluate(this.archive, program);
    // These public cases have already been used in development. Surface
    // only their loss count in revision. Never expose the holdout.
    const replay = publicAudit(program, [baseline, this.active, this.seed]);
    const publicLosses = replay.displaced + replay.lost.length;
    const broken = publicLosses + dev.broken.length + regressions.size + challenge.broken.length +
      compare(evaluate(this.dev, this.active), after).broken.length;
    const gain = dev.fixed.length;
    const testRemaining = challenge.broken.length + challenge.missed.length;
    const eligible = gain > 0 && broken === 0 && challenge.fixed.length > 0 && testRemaining === 0 &&
      !this.rejected.includes(id) && noLeaks([...this.dev, ...this.archive, ...test], program);
    return { patch, id, gain, broken, publicLosses, remaining: after.size, testFixed: challenge.fixed.length,
      testRemaining, removed: 0, eligible, failures: [...after].slice(0, 6) };
  }

  // Simplification runs on development and retained tests only. No second
  // attempt at the holdout, even when simplification failed to generalize.
  finalize(reports: Assessment[]) {
    if (this.audited) throw new Error("sealed_experiment");
    let best = reports.filter(r => r.eligible).sort((a, b) => b.gain - a.gain ||
      a.patch.code.length - b.patch.code.length ||
      a.patch.code.join("").length - b.patch.code.join("").length)[0];
    if (!best) { this.audited = true; return null; }
    for (let i = best.patch.code.length - 1; i >= 0 && best.patch.code.length > 1; i--) {
      const simpler = this.assess({ ...best.patch, code: best.patch.code.filter((_, j) => j !== i) });
      if (simpler.eligible && simpler.gain >= best.gain &&
        !compare(evaluate(this.dev, this.program(best.patch)),
          evaluate(this.dev, this.program(simpler.patch))).broken.length) {
        best = { ...simpler, removed: best.removed + 1 };
      }
    }
    this.audited = true;
    const audit = [...deck(this.lane, "holdout", [...scenarios(this.lane, true), ...this.held]), ...shortCases(this.lane, true)];
    const program = this.program(best.patch);
    const after = evaluate(audit, program);
    const holdout = compare(evaluate(audit, this.seed), after);
    const landmarks = publicAudit(program, [baseline, this.active, this.seed]);
    const passed = landmarks.displaced === 0 && !landmarks.lost.length &&
      holdout.fixed.length > 0 && holdout.broken.length === 0 &&
      [this.active, baseline].every(p => !compare(evaluate(audit, p), after).broken.length) &&
      noLeaks(audit, program);
    return { best, holdout, landmarks, passed, program };
  }
}

export function retainProbes(previous: Probe[], extra: Probe): Probe[] {
  const unique = new Map<string, Probe>();
  for (const p of [...previous, extra]) unique.set(JSON.stringify(p), p);
  return [...unique.values()].slice(-16);
}
