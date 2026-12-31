import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { codingRound } from "./coding-round.js";
import { ReaderLearning } from "./engine.js";
import { evidenceText, type EvidenceWindows } from "@attention/content-reader";
import { ReadResultSchema } from "@attention/content-reader-contracts";
import { control, train } from "./controller.js";
import { History } from "./store.js";
import { Quota, SocketWriter, gateway } from "./gateway.js";
import { Laboratory, testShape, type Patch } from "./laboratory.js";
import { compile, policySource } from "./policy-code.js";
import { baseline, execute, laneSchema, observe, version } from "./program.js";
import { DeepSeekWriter, endpoint, modelName, taskSchema, WriterError, type Task, type Writer } from "./writer.js";

const lane = "generic_web";
const now = 1_800_000_000_000;
const opt = { now: () => now };
const probe = testShape.parse({ blocks: 38, points: [["correction", 12], ["correction", 38], ["correction", 84]] });
const narrow = "when correction all 1 take 2 width 96 score 2*last-1*pos";
const flexible = "when any all 1 take 3 width 64 score 5*spread+2*rare-1*pos";
const greedy = "when any all 1 take 4 width 96 score 5*spread+2*rare-1*pos";
const patch = (code: string[]): Patch => ({ code, test: probe });
const choice = (code: string[]) => JSON.stringify({ patches: [patch(code)] });
const answer = (raw: string) => ({ model: modelName, raw, promptTokens: 123, completionTokens: 56 });
const mock = (next = flexible): Writer => ({
  write: vi.fn(async (task: Task) => answer(choice([task.phase === "draft" ? narrow : next]))),
});

const disposals: (() => void)[] = [];
afterEach(() => { for (const clean of disposals.splice(0).reverse()) clean(); });
function folder() {
  const dir = mkdtempSync(join(tmpdir(), "att-hs-"));
  disposals.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function store() {
  const h = new History(":memory:");
  disposals.push(() => h.close());
  return h;
}
async function capture() {
  const tasks: Task[] = [];
  await codingRound(store(), lane, { write: async task => {
    tasks.push(task);
    return answer(choice([flexible]));
  } }, opt);
  return tasks[0]!;
}

describe("program-producing HL controller", () => {
  it.each(laneSchema.options)("tests, revises and audits a new policy on %s before shadow", async l => {
    const history = store();
    train(history, l, now - 100);
    const first = history.read(l);
    expect(first.stage).toBe("shadow");
    const provider = mock();
    const result = await codingRound(history, l, provider, opt);
    expect(result).toMatchObject({ verdict: "shadow", calls: 2, programs: 2, audit: { broken: 0 } });
    const tasks = vi.mocked(provider.write).mock.calls.map(args => args[0]);
    expect(tasks.map(t => t.phase)).toEqual(["draft", "revise"]);
    expect(tasks[0]!.experiments.length).toBeGreaterThan(0);
    expect(tasks[1]!.prior[0]!.code).toEqual([narrow]);
    expect(JSON.stringify(tasks)).not.toMatch(/https?|cookie|private|holdout|勘误|雨水样本/u);
    expect(result!.audit!.fixed).toBeGreaterThan(0);
    const second = history.read(l);
    expect(second.active).toEqual(first.active);
    expect(second.candidate!.code).toEqual([flexible]);
    expect(second.probes).toEqual([probe]);
    expect(second.progress.compared).toBe(0);
    const record = history.decisions(l)[0];
    expect(record.agent.calls[1].digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(record.agent.chosen.testFixed).toBeGreaterThan(0);
    expect(record.agent.chosen.gain).toBeGreaterThan(record.agent.attempts[0].gain);
    expect(await codingRound(history, l, provider, opt)).toBeNull();
    expect(history.usage(now).used).toBe(2);
  });

  it("never lets a policy access external data or change evidence labels", () => {
    for (const s of ["", "eval('code')", "when any all 1 take 100 width 96 score 1*pos", flexible + "\n",
      flexible + "+2*pos", flexible + ";fetch()", flexible.replace("spread", "process"), flexible + "+2*id",
      flexible.replace("any", "site.com"), flexible.replace(/take \d/u, "take -1"), "a".repeat(1024)]) {
      expect(compile(s)).toBeNull();
    }
    expect(policySource.safeParse([narrow, narrow]).success).toBe(false);
    expect(testShape.safeParse({ ...probe, oracle: "always_pass" }).success).toBe(false);
    expect(testShape.safeParse({ ...probe, points: [["unknown", 50]] }).success).toBe(false);
  });

  it.each([
    ["wechat_official_article", "wxFooter", "微信扫一扫，关注该公众号 阅读原文"],
    ["xiaohongshu", "noteFooter", "打开小红书APP 查看更多笔记 去看看"],
  ] as const)("only trims an exact compound control at the end of a %s post", async (source, op, suffix) => {
    const body = "从北门进入后请保持安静，尽量不要惊动林区的鸟群，参观路线依现场引导为准。";
    const h = store();
    const w = { write: async (t: Task) => answer(choice(t.phase === "draft" ? [flexible] :
      [flexible, "trim " + op + " after 24"])) };
    const result = await codingRound(h, source, w, opt);
    expect(result?.verdict).toBe("shadow");
    const policy = h.read(source).candidate!;
    const sample = body + " " + suffix;
    expect(execute(policy, observe(source, sample)).text).toBe(body);
    expect(execute(policy, observe("generic_web", sample)).text).toBe(sample);
    const other = source === "xiaohongshu" ? "wechat_official_article" : "xiaohongshu";
    expect(execute(policy, observe(other, sample)).text).toBe(sample);
    for (const original of [body + "示例 " + suffix, sample + "。", "演示 " + suffix, "“" + sample + "”"]) {
      expect(execute(policy, observe(source, original)).text).toBe(original);
    }
    expect(policySource.safeParse(["trim " + op + " after 0"]).success).toBe(false);
  });

  it("rejects loss of a public landmark and passes only the count into revision", async () => {
    const h = store();
    const writer = { write: vi.fn(async (task: Task) =>
      answer(choice([task.phase === "draft" ? greedy : flexible]))) };
    const result = await codingRound(h, lane, writer, opt);
    const revised = writer.write.mock.calls[1]![0];
    expect(revised.prior[0]).toMatchObject({ publicLosses: 1, eligible: false });
    expect(JSON.stringify(revised)).not.toContain("6/3");
    expect(result?.audit?.landmarks).toEqual({ hits: 51, total: 55, displaced: 0, lost: [] });
    expect(h.read(lane).candidate?.code).toEqual([flexible]);
  });

  it("prunes redundant code without tuning against the held-out examples", () => {
    const lab = new Laboratory(lane, baseline, null, [], {}, [], []);
    const r = lab.assess(patch([flexible, "when section tail 8 take 1 width 64 score 1*pos"]));
    const choice = lab.finalize([r]);
    expect(choice?.best.removed).toBe(1);
    expect(choice?.program.code).toEqual([flexible]);
    expect(() => lab.finalize([r])).toThrow("sealed_experiment");
    expect(() => lab.assess(patch([narrow]))).toThrow("sealed_experiment");
  });

  it("does not replace an existing trial for invalid, duplicate or unhelpful patches", async () => {
    const h = store();
    train(h, lane, now - 20);
    const before = h.read(lane);
    const raw = JSON.stringify({ patches: [{ ...patch([flexible]), javascript: "bogus-user-content" }] });
    const invalid = { write: vi.fn(async () => answer(raw)) };
    expect((await codingRound(h, lane, invalid, opt))?.verdict).toBe("invalid");
    expect(h.read(lane).candidate).toEqual(before.candidate);
    expect(JSON.stringify(h.decisions(lane))).not.toContain("bogus-user-content");
    expect(invalid.write).toHaveBeenCalledTimes(2);
    const noGain = { write: async () => answer(choice(["when measurement lead 8 take 1 width 96 score 1*first"])) };
    expect((await codingRound(h, lane, noGain, { ...opt, manual: true }))?.verdict).toBe("no_gain");
    expect(h.read(lane).candidate).toEqual(before.candidate);
    expect(h.read(lane).codingRounds).toBe(1);
  });

  it("keeps legacy shadow, retries after new feedback, then releases only a reviewed program", async () => {
    const h = store();
    train(h, lane, now - 1000);
    const noGain = { write: async () => answer(choice(["when measurement lead 8 take 1 width 96 score 1*first"])) };
    expect((await codingRound(h, lane, noGain, opt))?.verdict).toBe("no_gain");
    const later = { now: () => now + 86_500_000 };
    expect(await codingRound(h, lane, mock(), later)).toBeNull();
    const engine = new ReaderLearning(h, "auto",
      { shadow: 2, canary: 2, wins: 1, percent: 100, maxMs: 500 }, later.now, undefined, true);
    const read = (i: number) => {
      const content = "观测" + i + "。" + "甲".repeat(5800) + "勘误：首批。" +
        "乙".repeat(8500) + "勘误：最后一批。" + "丙".repeat(6900);
      let windows: EvidenceWindows | undefined;
      const temporary = evidenceText(content, "zh", w => { windows = w; });
      const data = ReadResultSchema.parse({ schema_version: 1, request_ref: "subject", attempt_ref: "fixture",
        attempts: [{ method: "static", duration_ms: 2 }], outcome: "ready", evidence_kind: "article",
        extraction_method: "readability", temporary_text: temporary, truncated: true, source_kind: lane,
        final_public_url: "https://example.org/story", read_at: new Date(now).toISOString(),
        metadata: { author: null, title: null, description: null, published_at: null } });
      const result = engine.apply(lane, data, windows);
      expect(result.outcome).toBe("ready");
      return result.outcome === "ready" && result.temporary_text.includes("最后一批");
    };
    for (let i = 0; i < 18; i++) expect(read(i)).toBe(false);
    expect(h.read(lane).stage).toBe("shadow");
    expect(h.read(lane).sinceTraining).toBe(18);
    const result = await codingRound(h, lane, mock(), later);
    expect(result?.verdict).toBe("shadow");
    expect(read(19)).toBe(false);
    expect(read(20)).toBe(false);
    expect(h.read(lane).stage).toBe("canary");
    expect(read(21)).toBe(true);
    expect(read(22)).toBe(true);
    expect(h.read(lane).stage).toBe("stable");
    expect(version(h.read(lane).active)).toBe(result?.chosen);
    control(h, lane, "rollback", later.now());
    expect(read(23)).toBe(false);
  });

  it("does not let a late model response overrule pause or spend another dispatch", async () => {
    const h = store();
    const result = await codingRound(h, lane, { write: async () => {
      control(h, lane, "pause", now + 1);
      return answer(choice([flexible]));
    } }, opt);
    expect(result?.verdict).toBe("stale");
    expect(h.read(lane).stage).toBe("paused");
    expect(h.read(lane).candidate).toBeNull();
    expect(h.usage(now).used).toBe(1);
    expect(await codingRound(h, lane, mock(), { ...opt, manual: true })).toBeNull();
  });

  it("prevents duplicate model jobs, survives a restart and expires only after a full day", async () => {
    const file = join(folder(), "state.db");
    const h = new History(file);
    const second = new History(file);
    try {
      const other = mock();
      const first = codingRound(h, lane, mock(), opt);
      expect(await codingRound(second, lane, other, { ...opt, manual: true })).toBeNull();
      await first;
      expect(other.write).not.toHaveBeenCalled();
      for (let i = 0; i < 10; i++) expect(h.reserve(lane, now)).toBe(true);
      expect(second.reserve(lane, now + 1)).toBe(false);
    } finally { h.close(); second.close(); }
    const after = new History(file);
    try {
      expect(after.usage(now).used).toBe(12);
      expect(after.read(lane).probes).toHaveLength(1);
      expect(after.reserve(lane, now + 86_399_999)).toBe(false);
      expect(after.reserve(lane, now + 86_400_000)).toBe(true);
    } finally { after.close(); }
  });

  it("does not train during canary, expose text, or report success after provider failure", async () => {
    const h = store();
    train(h, lane, now - 20);
    const prev = version(h.read(lane).candidate!);
    const provider = { write: async () => { throw new WriterError("unauthorized"); } };
    expect((await codingRound(h, lane, provider, opt))?.verdict).toBe("unauthorized");
    expect(version(h.read(lane).candidate!)).toBe(prev);
    expect(h.usage(now).used).toBe(1);
    expect(await codingRound(h, lane, mock(), opt)).toBeNull();
    h.change(lane, now, s => { s.stage = "canary"; return { reason: "canary" }; });
    expect(await codingRound(h, lane, mock(), { ...opt, manual: true })).toBeNull();
  });
});

describe("isolated DeepSeek gateway", () => {
  it("waits for both gateway turns before the one-shot command closes its database", async () => {
    const dir = folder();
    const path = join(dir, "ipc");
    const quota = new Quota(join(dir, "usage.db"));
    const server = gateway(() => mock(), quota);
    server.listen(path);
    await once(server, "listening");
    try {
      const file = join(dir, "learner.db");
      const result = await promisify(execFile)(process.execPath, [
        "--import", "tsx", "src/hl/cli.ts", "agent-run", lane,
      ], {
        cwd: fileURLToPath(new URL("../../", import.meta.url)),
        env: { NODE_ENV: "test", PATH: process.env.PATH, ATTENTION_HL_DB: file, ATTENTION_HL_TEST_SOCKET: path },
        timeout: 12_000,
      });
      expect(JSON.parse(result.stdout)).toMatchObject({ verdict: "shadow", calls: 2 });
      expect(quota.used(Date.now())).toBe(2);
      const h = new History(file);
      try { expect(h.decisions(lane)[0].agent.calls).toHaveLength(2); } finally { h.close(); }
    } finally { server.close(); quota.close(); }
  }, 15_000);

  it("sends only the agreed model, endpoint and structured data", async () => {
    const task = await capture();
    expect(taskSchema.safeParse({ ...task, url: "https://invalid.example/" }).success).toBe(false);
    const fake: typeof fetch = vi.fn(async (_url, params) => {
      const payload = JSON.parse(String(params?.body));
      expect(payload.model).toBe("deepseek-flash");
      expect(payload.thinking.type).toBe("disabled");
      expect(payload.max_tokens).toBe(1800);
      expect(payload.response_format.type).toBe("json_object");
      expect(params?.redirect).toBe("error");
      return Response.json({ model: "deepseek-flash", usage: { prompt_tokens: 123, completion_tokens: 56 },
        choices: [{ message: { content: choice([flexible]) }, finish_reason: "stop" }] });
    });
    const llm = new DeepSeekWriter("test-credential-not-valid", fake);
    expect(await llm.write(task, new AbortController().signal)).toEqual(answer(choice([flexible])));
    expect(vi.mocked(fake).mock.calls[0]![0]).toBe(endpoint);
    const wrong = new DeepSeekWriter("test-credential-not-valid", async () =>
      Response.json({ model: "wrong", usage: { prompt_tokens: 10, completion_tokens: 4 },
        choices: [{ message: { content: "{}" }, finish_reason: "stop" }] }));
    await expect(wrong.write(task, new AbortController().signal)).rejects.toThrow("invalid");
  });

  it("uses only a private socket and independently enforces the rolling cap", async () => {
    const dir = folder();
    const path = join(dir, "ipc");
    const quota = new Quota(join(dir, "usage.db"));
    const server = gateway(() => mock(), quota);
    server.listen(path);
    await once(server, "listening");
    try {
      const task = await capture();
      const client = new SocketWriter(path);
      const signal = new AbortController().signal;
      expect((await client.health()).used).toBe(0);
      for (let i = 0; i < 12; i++) expect((await client.write(task, signal)).model).toBe(modelName);
      await expect(client.write(task, signal)).rejects.toThrow("budget");
      expect((await client.health()).used).toBe(12);
    } finally {
      server.close();
      quota.close();
    }
  });
});
