// Validate the exported program identities and run the real selected rules on
// synthetic inputs. Nothing is sent to the provider or the production reader.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { ReadResultSchema } from "../../packages/content-reader-contracts/src/index.js";
import { evidenceText, type EvidenceWindows } from "../../packages/content-reader/src/index.js";
import { ReaderLearning } from "../../apps/fetcher/src/hl/engine.js";
import { History } from "../../apps/fetcher/src/hl/store.js";
import { laneSchema, programSchema, version } from "../../apps/fetcher/src/hl/program.js";
import { deck } from "../../apps/fetcher/src/hl/trials.js";
import { Laboratory, edits } from "../../apps/fetcher/src/hl/laboratory.js";
import { modelName } from "../../apps/fetcher/src/hl/writer.js";

const [folder, release] = process.argv.slice(2);
if (!folder || !release) throw Error("provide the evidence directory and reader release ID");
const load = (name: string) => JSON.parse(readFileSync(join(folder, name + ".json"), "utf8"));
const receipts = (label: string) => load("rounds/" + release + "-" + label);
const gateway = receipts("status-review").gateway;
const programs = load("policies");
const h = new History(":memory:");
let total = 0;
const calls = new Set<string>();
let input = 0;
let output = 0;
for (const key of ["real", "generic_web", "wechat_official_article", "xiaohongshu", "generic_web-review", "xiaohongshu-review"]) {
  const record = key === "real" ? receipts(key)[0] : receipts(key);
  assert.equal(record.agent.model, modelName);
  for (const call of record.agent.calls) {
    assert.equal(call.model, modelName);
    assert.match(call.digest, /^[a-f0-9]{64}$/u);
    assert(call.promptTokens > 0 && call.completionTokens > 0);
    assert(call.completionTokens <= 1800);
    calls.add(call.digest);
    input += call.promptTokens;
    output += call.completionTokens;
    total += call.accepted;
  }
}
assert.equal(gateway.used, calls.size + 1); // first interrupted dispatch
assert(gateway.used <= 12 && gateway.configured);
console.log(JSON.stringify({ model: gateway.model, calls: gateway.used, recorded: calls.size, input, output, programs: total }));

for (const lane of laneSchema.options) {
  const candidate = programSchema.parse(programs[lane]);
  const original = receipts(lane);
  const last = original.reason === "agent_trial" ? original : receipts(lane + "-review");
  const record = last.agent;
  assert.equal(last.stage, "shadow");
  assert.equal(last.active, "baseline");
  assert.equal(last.candidate, version(candidate));
  assert.equal(record.verdict, "shadow");
  assert(record.audit.fixed > 0 && !record.audit.broken && !record.audit.landmarks.lost.length);
  const patch = edits.parse({ patches: [record.chosen.patch] }).patches[0]!;
  assert.deepEqual(candidate.code, patch.code);
  const lab = new Laboratory(lane, h.read(lane).active, null, [], {}, [], []);
  const probeResult = lab.assess(patch);
  assert(probeResult.eligible);
  const checked = lab.finalize([probeResult]);
  assert(checked?.passed && checked.landmarks.hits === 51);
  const sources = [...original.agent.attempts, ...(record.rewrites ?? [])].map(a =>
    edits.parse({ patches: [a.patch] }).patches[0]!);
  assert(sources.some(p => {
    const rules = record.mode === "revision_and_guard_simplification"
      ? p.code.map(s => s.replace(/ (middle|tail|lead|all) [1-8] take /u, " all 1 take ")) : p.code;
    return patch.code.every(c => rules.includes(c)) && JSON.stringify(p.test) === JSON.stringify(patch.test);
  }), "no program lineage");
  h.change(lane, Date.now(), state => {
    state.auditedCandidate = last.candidate;
    state.candidate = candidate;
    state.stage = "shadow";
    return { reason: "agent_trial" };
  });
  const seed = deck(lane, "development", [patch.test]).find(t => t.id === "geometry-0")!;
  let measured = false;
  let started = 0;
  let maxMs = 0;
  const elapsed = () => {
    const t = performance.now();
    if (measured) maxMs = Math.max(maxMs, t - started);
    else started = t;
    measured = !measured;
    return t;
  };
  const reader = new ReaderLearning(h, "auto", undefined, Date.now, elapsed, true);
  const run = (seq: number) => {
    const body = String(seq).padStart(6, "0") + seed.input.body.slice(6);
    let src: EvidenceWindows | undefined;
    const originalText = evidenceText(body, "zh", w => { src = w; });
    const data = ReadResultSchema.parse({
      schema_version: 1, request_ref: "preview", attempt_ref: "offline",
      attempts: [{ method: "static", duration_ms: 2 }], outcome: "ready", evidence_kind: "article",
      extraction_method: "readability", temporary_text: originalText, truncated: true, source_kind: lane,
      final_public_url: "https://example.org/demo", read_at: new Date().toISOString(),
      metadata: { author: null, title: null, description: null, published_at: null },
    });
    const response = reader.apply(lane, data, src);
    assert(response.outcome === "ready");
    if (h.read(lane).stage === "paused") {
      throw new Error(lane + " halted: " + h.decisions(lane, 1)[0].reason + " peakMs=" + maxMs.toFixed(2));
    }
    const changed = response.temporary_text !== originalText;
    if (changed) assert(seed.keep.every(x => response.temporary_text.includes(x)));
    return changed;
  };
  for (let i = 0; i < 24; i++) assert.equal(run(i), false);
  assert.equal(h.read(lane).stage, "canary");
  let changed = 0;
  let attempts = 0;
  while (h.read(lane).stage === "canary" && attempts < 1000) {
    if (run(24 + attempts++)) changed++;
  }
  assert.equal(changed, 12);
  assert.equal(h.read(lane).stage, "stable");
  assert.equal(version(h.read(lane).active), last.candidate);
  assert(run(1100));
  assert.equal(reader.status().errors, 0);
  console.log(JSON.stringify({ lane, policy: last.candidate, preserved: checked.landmarks.hits,
    shadow: 24, attempts, changed, peakMs: Number(maxMs.toFixed(2)), offlineStage: h.read(lane).stage }));
}
h.close();
