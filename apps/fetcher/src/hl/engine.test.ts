import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyDocument, evidenceText, type EvidenceWindows } from "@attention/content-reader";
import { ReadResultSchema } from "@attention/content-reader-contracts";
import { createApp } from "../index.js";
import { advise, control, queueProposals, train } from "./controller.js";
import { ReaderLearning } from "./engine.js";
import { baseline, execute, observe, programSchema, version } from "./program.js";
import { History } from "./store.js";
import { explore } from "./trials.js";

const disposal: (() => void)[] = [];
afterEach(() => { for (const close of disposal.splice(0).reverse()) close(); });
const lane = "generic_web";
const gate = { shadow: 2, canary: 2, wins: 1, percent: 100, maxMs: 500 };
const secret = "test-only-attention-hl-secret-12345678";
function history(file = ":memory:") {
  const h = new History(file);
  disposal.push(() => h.close());
  return h;
}
function body(i: number) {
  return "山地观测" + i + "。" + "采集记录。".repeat(1200) + "勘误：只统计东岸。" +
    "记录完整。".repeat(3200) + "结论没有改变。";
}
function fixture(h: History, mode: "auto" | "shadow" = "auto", limits = gate) {
  const learning = new ReaderLearning(h, mode, limits);
  let html = "";
  const fetchOperation = vi.fn(async (url: string) => ({
    status: 200, body: html, finalUrl: url, redirects: [], contentType: "text/html",
  }));
  const app = createApp(secret, { learning, fetchOperation });
  const read = async (value: string, sourceKind = lane as string, url = "https://example.org/private-query") => {
    html = value;
    const result = await app.request("/v1/read", { method: "POST",
      headers: { authorization: "Bearer " + secret, "Content-Type": "application/json" },
      body: JSON.stringify({ sourceKind, url, request_ref: "session-private", attempt_ref: "attempt-private" }) });
    expect(result.status).toBe(200);
    const parsed = ReadResultSchema.parse(await result.json());
    return parsed.outcome === "ready" ? parsed.temporary_text : parsed.outcome === "skipped" ? parsed.reason : parsed.code;
  };
  return { read, app, fetchOperation, learning };
}

describe("bounded HL reader", () => {
  it("tests multiple programs against the same baseline and a separate holdout", () => {
    const { trials, winner } = explore(lane, baseline, { condition: 4 }, []);
    expect(trials.length).toBeGreaterThanOrEqual(5);
    const picked = trials.find(t => t.program === winner)!;
    expect(picked.dev.broken).toEqual([]);
    expect(picked.holdout?.broken).toEqual([]);
    expect(picked.holdout!.fixed.length).toBeGreaterThan(0);
    expect(new Set(trials.map(t => version(t.program))).size).toBe(trials.length);
    expect(trials.filter(t => t.holdout)).toHaveLength(1);
    expect(explore(lane, winner!, {}, []).winner).toBeNull();
  });

  it("replays the real read interface through shadow, canary, promotion and manual rollback", async () => {
    const h = history();
    const { read, fetchOperation } = fixture(h);
    expect(train(h, lane, 10)?.stage).toBe("shadow");
    const run = (i: number) => read("<article><p>" + body(i) + "</p></article>");
    expect(await run(1)).not.toContain("勘误");
    await run(1);
    expect(h.read(lane).progress.compared).toBe(1);
    expect(await run(2)).not.toContain("勘误");
    expect(h.read(lane).stage).toBe("canary");
    expect(await run(3)).toContain("勘误");
    expect(await run(4)).toContain("只统计东岸");
    expect(h.read(lane).stage).toBe("stable");
    expect(await run(5)).toContain("勘误");
    expect(control(h, lane, "rollback", 15).stage).toBe("paused");
    expect(await run(6)).not.toContain("勘误");
    expect(h.decisions(lane).map(d => d.reason)).toEqual(["rollback", "promoted", "canary", "trial"]);
    expect(fetchOperation).toHaveBeenCalledTimes(7);
    expect(h.read(lane).memory.length).toBeGreaterThan(0);
    expect(h.read("xiaohongshu").observations).toBe(0);
  });

  it("counts upstream barriers without treating them as policy training", async () => {
    const h = history();
    const { read, app } = fixture(h);
    const url = "https://mp.weixin.qq.com/s/fixture";
    let captured = false;
    const html = '<div class="weui-msg">请完成验证</div><div id="js_content">' + body(7) + "</div>";
    expect(classifyDocument({ finalUrl: url, html, sourceKind: "wechat_official_article", status: 200 },
      () => { captured = true; }).code).toBe("verification_required");
    expect(captured).toBe(false);
    expect(await read(html, "wechat_official_article", url)).toBe("verification_required");
    expect(h.read("wechat_official_article")).toMatchObject({ outcomes: { verification_required: 1 }, memory: [], sinceTraining: 0 });
    expect((await app.request("/v1/hl/status")).status).toBe(401);
    const response = await app.request("/v1/hl/status", { headers: { authorization: "Bearer " + secret } });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.status).toBe(200);
    expect(await response.text()).not.toMatch(/山地观测|session-private|mp\.weixin|fixture|请完成验证/u);
  });

  it("does not serve a candidate in shadow-only mode", async () => {
    const h = history();
    const { read } = fixture(h, "shadow");
    train(h, lane, 99);
    for (let i = 0; i < 6; i++) expect(await read("<article>" + body(i) + "</article>")).not.toContain("勘误");
    expect(h.read(lane).stage).toBe("shadow");
    expect(h.read(lane).progress.served).toBe(0);
  });

  it("moves an unsafe cut to a free edge and stops when every edge is protected", async () => {
    const h = history();
    const { read } = fixture(h);
    train(h, lane, 1);
    await read("<article>" + body(1) + "</article>");
    await read("<article>" + body(2) + "</article>");
    const input = "普通内容。".repeat(888) + "定义为人工复核。" + body(3).slice(4450);
    const result = await read("<article>" + input + "</article>");
    expect(result).toContain("定义为人工复核");
    expect(result).toContain("勘误");
    expect(h.read(lane).stage).toBe("canary");

    let packed = "甲".repeat(21_000);
    const place = (i: number, marker: string) => { packed = packed.slice(0, i) + marker + packed.slice(i + marker.length); };
    evidenceText(packed, "zh", ({ranges}) => {
      for (const [i, r] of ranges.entries()) {
        if (i > 0) place(r.start + 8, "1%");
        if (i < ranges.length - 1) place(r.end - 20, "2%");
      }
    });
    place(6200, "勘误");
    const unchanged = await read("<article>" + packed + "</article>");
    expect(unchanged === evidenceText(packed, "zh")).toBe(true);
    expect(h.read(lane).stage).toBe("paused");
    expect(h.decisions(lane)[0].reason).toBe("regression");
  });

  it("restores the selected version on restart and retains only non-content history", async () => {
    const dir = mkdtempSync(join(tmpdir(), "attention-hl-test-"));
    disposal.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "state.sqlite");
    const writer = new History(file);
    train(writer, lane, 100);
    const test = fixture(writer);
    await test.read("<article>" + body(123) + "</article>");
    const state = writer.read(lane);
    writer.close();
    const other = history(file);
    expect(other.read(lane)).toEqual(state);
    expect(JSON.stringify([state, other.decisions(lane)])).not.toMatch(/private-query|session-private|attempt-private|山地观测|只统计东岸/u);
  });

  it("bounds external programs and never accepts new text, URLs, executable code or judge settings", async () => {
    const h = history();
    for (const p of [{ ...baseline, code: "unsafe" }, { ...baseline, ops: ["eval"] }, { ...baseline, picks: 400 },
      { ...baseline, context: 800 }, { ...baseline, ops: ["condition", "condition"] }]) {
      expect(() => queueProposals(h, lane, [p], 20)).toThrow();
    }
    h.change(lane, 200, state => { state.sinceTraining = 20; return undefined; });
    const completeJson = vi.fn(async (_input: {user: string}) => ({ programs: [{...baseline, ops: ["correction"]}] }));
    expect(await advise(h, lane, { completeJson }, 1_000_000)).toBe(true);
    const ctx = JSON.parse(completeJson.mock.calls[0]![0].user);
    expect(Object.keys(ctx)).toEqual(["lane", "current", "faults", "rejected", "previous"]);
    expect(h.read(lane).stage).toBe("idle");
    expect(train(h, lane, 1_000_001)?.stage).toBe("shadow");
    expect(h.decisions(lane)[0].trials.some((t: {origin: string}) => t.origin === "agent")).toBe(true);
    expect(await advise(h, lane, { completeJson }, 1_000_002)).toBe(false);
  });

  it("keeps the original on storage failure", async () => {
    const h = new History(":memory:");
    const { read } = fixture(h);
    h.close();
    expect(await read("<article><p>页面仍然可读。</p></article>")).toContain("页面仍然可读");
  });

  it("enforces ordering and the output budget for all proposed programs", () => {
    let windows: EvidenceWindows | undefined;
    const text = body(21);
    const d = classifyDocument({ finalUrl: "https://example.com", status: 200, sourceKind: lane,
      html: "<article>" + text + "</article>" }, s => { windows = s; });
    for (const { program } of explore(lane, baseline, {}, []).trials) {
      const choice = execute(programSchema.parse(program), observe(lane, d.text!, windows));
      expect(choice.text.length).toBeLessThanOrEqual(12000);
      let pos = 0;
      for (const piece of choice.text.split("\n[…中间内容省略…]\n")) {
        expect(text.indexOf(piece, pos)).toBeGreaterThanOrEqual(pos);
        pos = text.indexOf(piece, pos) + piece.length;
      }
    }
  });
});
