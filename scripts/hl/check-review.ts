// Offline review rehearsal. The input folder contains the bounded reports
// exported by the operator, never a production SQLite file or a model key.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { join } from "node:path";
import { train } from "../../apps/fetcher/src/hl/controller.js";
import { History } from "../../apps/fetcher/src/hl/store.js";
import { modelName, type Writer } from "../../apps/fetcher/src/hl/writer.js";
import { review } from "./refine.js";

if (process.env.NODE_ENV !== "test") throw new Error("run in test mode");
const [dir, release] = process.argv.slice(2);
if (!dir || !release) throw new Error("expected evidence folder and version");
for (const lane of ["xiaohongshu", "generic_web", "wechat_official_article"] as const) {
  const h = new History(":memory:");
  try {
    const src = JSON.parse(readFileSync(join(dir, release + "-" + lane + ".json"), "utf-8"));
    train(h, lane, Date.now() - 1000);
    h.change(lane, Date.now(), s => {
      s.round = src.round;
      s.codingResult = src.agent.verdict;
      s.codingRounds = 1;
      return { reason: src.reason, agent: src.agent };
    });
    let calls = 0;
    const model: Writer = { write: async task => {
      assert.equal(task.phase, "revise");
      calls++;
      return { model: modelName, promptTokens: 1, completionTokens: 1, raw: JSON.stringify({
        patches: [{ code: ["when section all 1 take 3 width 64 score 1*spread"],
          test: { blocks: 42, points: [["section", 16], ["section", 38], ["section", 83]] } }],
      }) };
    } };
    if (src.reason !== "agent_rejected") {
      await assert.rejects(review(h, lane, model, true));
      assert.equal(calls, 0);
      continue;
    }
    const dry = await review(h, lane, model);
    assert.equal(calls, 0);
    const result = dry.status === "rewrite_needed" ? await review(h, lane, model, true) : dry;
    assert.equal(result.status, "shadow");
    assert.equal(h.read(lane).active.ops.length, 0);
    assert.equal(h.read(lane).probes.length, 1);
    assert.equal(h.usage(Date.now()).used, calls);
    await assert.rejects(review(h, lane, model, true));
    console.log(lane, "offline", result.status, "mock calls", calls);
  } finally { h.close(); }
}
