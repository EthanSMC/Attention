// Exercise the deployed thresholds using a private temporary store and
// injected HTML. This program neither runs a server nor contacts any site.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { control, queueProposals, train } from "../../apps/fetcher/src/hl/controller.js";
import { ReaderLearning } from "../../apps/fetcher/src/hl/engine.js";
import { laneSchema, version, type Lane } from "../../apps/fetcher/src/hl/program.js";
import { History } from "../../apps/fetcher/src/hl/store.js";

process.env.NODE_ENV = "test";
const { createApp } = await import("../../apps/fetcher/src/index.js");
const secret = randomUUID();
const dir = mkdtempSync(join(tmpdir(), "attention-replay-"));
const file = join(dir, "history.db");
const cases = {
  wechat_official_article: ["https://mp.weixin.qq.com/s/sample", "微信扫一扫关注该公众号"],
  xiaohongshu: ["https://www.xiaohongshu.com/explore/abc123", "打开小红书APP 查看更多笔记"],
  generic_web: ["https://example.org/article", "勘误"],
} as const;

function fixture(history: History, slow = false) {
  let clock = 0;
  const elapsed = slow ? () => (clock += 51) : undefined;
  const reader = new ReaderLearning(history, "auto", undefined, Date.now, elapsed);
  assert.deepEqual(reader.status().limits, { shadow: 24, canary: 12, wins: 3, percent: 10, maxMs: 50 });
  let html = "";
  const app = createApp(secret, {
    learning: reader,
    fetchOperation: async (url) => ({ status: 200, body: html, finalUrl: url,
      contentType: "text/html", redirects: [] }),
  });
  return async (lane: Lane, id: number, blocked = false) => {
    const [url, marker] = cases[lane];
    const start = "测量记录" + id + "。";
    const story = start + "本次步行历时两小时，途中小雨，请留意气温变化，沿途没有补给。 ";
    html = lane === "generic_web"
      ? "<article>" + start + "采集记录。".repeat(1200) + "勘误：只统计东岸。" + "记录完整。".repeat(3200) + "复核完毕。</article>"
      : lane === "wechat_official_article"
        ? '<div id="js_content">' + story + marker + "</div>"
        : '<div id="detail-desc">' + story + marker + "</div>";
    if (blocked) html = '<div class="verify-mask">请完成安全验证</div>' + html;
    const res = await app.request("/v1/read", {
      method: "POST", headers: { authorization: "Bearer " + secret, "content-type": "application/json" },
      body: JSON.stringify({ url, sourceKind: lane, request_ref: "trial-" + id, attempt_ref: "private-test" }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    if (blocked) {
      assert.equal(data.code, "verification_required");
      assert(!data.temporary_text);
      return false;
    }
    assert.equal(data.outcome, "ready", lane + " " + data.code);
    const text = data.temporary_text as string;
    assert(text.startsWith(start) && text.length <= 12000);
    if (lane === "generic_web") assert(text.endsWith("复核完毕。"));
    assert.equal(reader.status().errors, 0);
    return lane === "generic_web" ? text.includes(marker) : !text.includes(marker);
  };
}

async function exercise(lane: Lane) {
  let history = new History(file);
  try {
    const initial = train(history, lane, Date.now());
    assert.equal(initial?.stage, "shadow");
    const first = history.read(lane).candidate;
    assert(first);
    let read = fixture(history);
    if (lane !== "generic_web") await read(lane, 0, true);
    assert.equal(history.read(lane).progress.compared, 0);
    assert.equal(await read(lane, 1), false);
    assert.equal(await read(lane, 1), false);
    assert.equal(history.read(lane).progress.compared, 1);
    for (let i = 2; i <= 24; i++) {
      assert.equal(history.read(lane).stage, "shadow");
      assert.equal(await read(lane, i), false);
    }
    assert.equal(history.read(lane).stage, "canary");
    let attempts = 0;
    let changed = 0;
    while (history.read(lane).stage === "canary" && attempts < 1000) {
      if (await read(lane, 25 + attempts++)) changed++;
    }
    assert.equal(changed, 12);
    assert.equal(history.read(lane).stage, "stable");
    const [promotion, canary] = history.decisions(lane);
    assert.equal(promotion.reason, "promoted");
    assert.equal(promotion.evidence.served, 12);
    assert.equal(canary.evidence.compared, 24);
    assert.equal(canary.evidence.served, 0);
    history.close();
    history = new History(file);
    assert.equal(version(history.read(lane).active), version(first));
    read = fixture(history);
    assert(await read(lane, 1500));
    assert.equal(await fixture(history, true)(lane, 1501), false);
    assert.equal(history.read(lane).stage, "paused");
    assert.equal(history.decisions(lane)[0].reason, "latency");
    assert.equal(version(history.read(lane).active), "baseline");
    assert.equal(await read(lane, 1502), false);

    // An offline coding agent may revise the program. No proposal can skip
    // development, holdout and shadow. The retired policy stays rejected.
    control(history, lane, "resume", Date.now());
    const revision = { ...first, context: first.context === 160 ? 240 : 160 };
    queueProposals(history, lane, [revision], Date.now());
    const second = train(history, lane, Date.now());
    assert.equal(second?.round, 2);
    assert.equal(second?.stage, "shadow");
    assert.notEqual(second?.winner, version(first));
    assert(history.decisions(lane)[0].trials.some((t: {origin: string}) => t.origin === "agent"));
    assert.equal(await read(lane, 1503), false);
    control(history, lane, "rollback", Date.now());
    assert.equal(history.read(lane).stage, "paused");
    assert.equal(version(history.read(lane).active), "baseline");
    assert(!/测量记录|复核完毕|私有内容|example\.org|weixin\.qq|xiaohongshu\.com|private-test/u.test(
      JSON.stringify([history.read(lane), history.decisions(lane, 64)])));
    console.log(JSON.stringify({ lane, candidates: initial?.candidates, shadow: 24, attempts, changed,
      persisted: true, autoRollback: true, revised: second?.stage, manualRollback: true }));
  } finally {
    history.close();
  }
}

try {
  for (const lane of laneSchema.options) await exercise(lane);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
