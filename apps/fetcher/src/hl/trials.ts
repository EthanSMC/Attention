import { evidenceText, type EvidenceWindows } from "@attention/content-reader";
import { z } from "zod";
import { baseline, execute, observe, operation, operations, version, type Lane, type Observation, type Operation, type Program } from "./program.js";

export type Case = { id: string; input: Observation; keep: string[]; reject: string[] };
export type Faults = Partial<Record<Operation, number>>;
export const replaySchema = z.object({
  blocks: z.number().int().min(13).max(128),
  points: z.array(z.tuple([operation, z.number().int().min(0).max(100)])).min(1).max(8),
}).strict();
export type Replay = z.infer<typeof replaySchema>;

// Only quantized geometry survives the request. A replay is a synthetic
// counterexample, never a stored copy, URL, content hash, or user identifier.
export function geometry(input: Observation): Replay | null {
  if (!input.signals.some(s => !s.covered)) return null;
  const blocks = Math.max(13, Math.min(128, Math.round(input.body.length / 1_000)));
  const points: Replay["points"] = [];
  for (const s of [...input.signals].sort((a, b) => Number(a.covered) - Number(b.covered))) {
    const at = Math.round(100 * s.start / input.body.length);
    if (points.every(([, pos]) => Math.abs(at - pos) > 2)) points.push([s.op, at]);
    if (points.length === 8) break;
  }
  return { blocks, points };
}
export interface Contrast { fixed: string[]; broken: string[]; missed: string[]; }
export interface Trial {
  program: Program;
  origin: "search" | "agent";
  dev: Contrast;
  holdout?: Contrast;
  gain: number;
}

// Author-written ground truth is not produced or modified by the policy search.
// Use different wording and positions for the final check. These are engineering
// controls, not a measurement of live retrieval or generalization.
const examples = {
  development: [
    ["更正：此次调查已取消。", "调查已取消"],
    ["仅适用于雨季，旱季请另行测量。", "旱季请另行测量"],
    ["术语定义为连续五天无降雨。", "连续五天无降雨"],
    ["第二章 河道迁徙沿革。", "河道迁徙沿革"],
    ["整条线路约有三段，其中步道全长45公里。", "步道全长45公里"],
  ],
  holdout: [
    ["勘误：表格中的南北两列应当对调。", "南北两列应当对调"],
    ["结算不包括周末两天的补贴。", "周末两天的补贴"],
    ["缓冲区是指湖岸向外延伸的一片树林。", "延伸的一片树林"],
    ["（三）历史遗迹的保护与修复。", "历史遗迹的保护"],
    ["对照实验发现误差降到了0.31%。", "降到了0.31%"],
  ],
} as const;

export function deck(lane: Lane, split: keyof typeof examples, replays: Replay[]): Case[] {
  const cases: Case[] = [];
  const add = (id: string, body: string, keep: string[], reject: string[] = []) => {
    let source: EvidenceWindows | undefined;
    const original = evidenceText(body, "zh", s => { source = s; });
    cases.push({ id, input: observe(lane, original, source), keep, reject });
  };
  const dev = split === "development";
  const filler = dev ? "河岸观测资料。" : "雨水样本编号。";
  for (const [i, [paragraph, mark]] of examples[split].entries()) {
    const n = dev ? 3100 : 5400;
    const offset = dev ? 850 + i * 50 : 390 + i * 80;
    add("article-" + i, "开题依据。" + filler.repeat(offset) + paragraph + filler.repeat(n - offset) + "复核完毕。",
      ["开题依据", mark, "复核完毕"]);
  }
  // Similar successful cases catch accidental removal and displaced context.
  add("short", "作者在介绍如何操作：微信扫一扫关注该公众号。这仅用于讲解界面。", ["微信扫一扫", "讲解界面"]);
  add("quote", "原话是“打开小红书APP 查看更多笔记”，不要把这句话误当作系统按钮。", ["查看更多笔记", "系统按钮"]);
  add("anchor", "不能删除。" + filler.repeat(1400) + "中心观察。" + filler.repeat(1400) + "最终结论。", ["不能删除", "中心观察", "最终结论"]);
  if (lane !== "generic_web") {
    const cta = lane === "wechat_official_article" ? "微信扫一扫关注该公众号" : "打开小红书APP 查看更多笔记";
    const main = dev ? "今天从东门徒步到北门，再沿着湖边原路返回，沿途没有补给站。"
      : "参观预约已经截止，临时来访的游客可以先到附近的图书馆等候。";
    add("footer", main + " " + cta, [main], [cta]);
  }
  replays.forEach((replay, i) => {
    const size = replay.blocks * 1_000;
    let body = filler.repeat(Math.ceil(size / filler.length)).slice(0, size);
    const keep: string[] = [];
    for (const [op, at] of replay.points) {
      const example = examples[split][operations.indexOf(op)];
      if (!example) continue;
      const phrase = example[0] + "标注" + at + "。";
      const pos = Math.min(size - phrase.length, Math.round(size * at / 100));
      body = body.slice(0, pos) + phrase + body.slice(pos + phrase.length);
      keep.push(phrase);
    }
    add("geometry-" + i, body, keep);
  });
  return cases;
}

export function evaluate(cases: Case[], candidate: Program): Set<string> {
  const failures = new Set<string>();
  for (const test of cases) {
    const result = execute(candidate, test.input);
    const text = result.text;
    if (result.lost) failures.add(test.id + "/lost");
    test.keep.forEach((mark, i) => { if (!text.includes(mark)) failures.add(test.id + "/keep-" + i); });
    test.reject.forEach((mark, i) => { if (text.includes(mark)) failures.add(test.id + "/noise-" + i); });
  }
  return failures;
}

export function compare(before: Set<string>, after: Set<string>): Contrast {
  return {
    fixed: [...before].filter(k => !after.has(k)),
    broken: [...after].filter(k => !before.has(k)),
    missed: [...before].filter(k => after.has(k)),
  };
}

function proposals(lane: Lane, current: Program, faults: Faults): Program[] {
  const permitted = operations.filter(op => op === "wxFooter" ? lane === "wechat_official_article" :
    op === "noteFooter" ? lane === "xiaohongshu" : true);
  const priority = [...permitted].sort((a, b) => (faults[b] ?? 0) - (faults[a] ?? 0));
  const variants: Program[] = [];
  for (const op of priority) {
    variants.push({ ops: [op], context: 160, picks: 1 });
    const rest = [...new Set([...current.ops, ...priority])].filter(x => x !== op && permitted.includes(x));
    variants.push({ ops: [op, ...rest], context: 160, picks: 3 });
  }
  variants.push({ ops: priority, context: 96, picks: 4 }, { ops: [...priority].reverse(), context: 240, picks: 2 });
  // Try removing a rule, too. A shorter equivalent program may be used as the
  // starting point for the next round but cannot ship without a measured gain.
  for (const op of current.ops) variants.push({ ...current, ops: current.ops.filter(x => x !== op) });
  return variants;
}

export function explore(lane: Lane, current: Program, faults: Faults, rejected: string[], agent: Program[] = [], memory: Replay[] = []) {
  const dev = deck(lane, "development", memory.filter((_, i) => i % 3 !== 2));
  const prior = evaluate(dev, current);
  const seen = new Set([version(current), ...rejected]);
  const trials: Trial[] = [];
  const order = operations.slice(0, 5);
  for (const p of [...agent, ...proposals(lane, current, faults)]) {
    if (seen.has(version(p))) continue;
    seen.add(version(p));
    const contrast = compare(prior, evaluate(dev, p));
    const gain = contrast.fixed.reduce((sum, id) => {
      const op = id.startsWith("footer") ? (lane === "xiaohongshu" ? "noteFooter" : "wxFooter") :
        order[Number(id.match(/^article-(\d+)/u)?.[1])];
      return sum + 1 + (op ? Math.min(10, faults[op] ?? 0) : 0);
    }, 0);
    trials.push({ program: p, origin: agent.includes(p) ? "agent" : "search", dev: contrast, gain });
  }
  trials.sort((a, b) => b.gain - a.gain || a.program.ops.length - b.program.ops.length);
  const best = trials.find(t => t.gain > 0 && !t.dev.broken.length);
  if (!best) return { trials, winner: null };
  const audit = deck(lane, "holdout", memory.filter((_, i) => i % 3 === 2));
  const result = evaluate(audit, best.program);
  best.holdout = compare(evaluate(audit, current), result);
  const passed = best.holdout.fixed.length > 0 && !best.holdout.broken.length &&
    !compare(evaluate(audit, baseline), result).broken.length;
  return { trials, winner: passed ? best.program : null };
}
