// One anonymous read per source through the internal fetcher. Does not create
// accounts, subscriptions or collections. Do not retry a challenge or sign in.
import assert from "node:assert/strict";

const origin = "http://127.0.0.1:4100/v1";
const key = process.env.FETCHER_SHARED_SECRET;
if (!key || key.length < 32) throw Error("missing internal credentials");
const headers = { "content-type": "application/json", authorization: "Bearer " + key };
assert(/^https:\/\/mp\.weixin\.qq\.com\/s\/[0-9a-z_-]{20,40}$/iu.test(process.env.ATTENTION_SMOKE_WECHAT ?? ""), "provide an approved public wechat_official_article fixture");
assert(/^https:\/\/www\.xiaohongshu\.com\/explore\/[0-9a-f]{24}$/u.test(process.env.ATTENTION_SMOKE_XHS ?? ""), "provide an approved public xiaohongshu fixture");
const inputs = [
  ["wechat_official_article", process.env.ATTENTION_SMOKE_WECHAT],
  ["xiaohongshu", process.env.ATTENTION_SMOKE_XHS],
  ["generic_web", "https://www.gov.cn/zhengce/2021-10/27/content_5646697.htm"],
];
const markers = ["共同体意识", "温室气体排放控制", "产业低碳化", "全球气候治理", "应对气候变化中国倡议"];

async function snapshot() {
  const response = await fetch(origin + "/hl/status", { headers, signal: AbortSignal.timeout(3000) });
  assert(response.ok, "status unavailable");
  const report = await response.json();
  assert(report.mode === "auto" && !report.errors, "policy unavailable");
  return report.lanes;
}

const before = await snapshot();
for (const [sourceKind, url] of inputs) {
  const response = await fetch(origin + "/read", {
    method: "POST", headers, signal: AbortSignal.timeout(14000),
    body: JSON.stringify({ request_ref: "release-" + sourceKind, attempt_ref: "public-smoke", url, sourceKind }),
  });
  assert(response.ok, "read transport failed");
  const data = await response.json();
  const body = data.temporary_text ?? "";
  const ready = data.outcome === "ready";
  assert(ready === Boolean(body) && body.length <= 12000, "invalid text boundary");
  const long = sourceKind === "generic_web";
  const found = markers.filter(m => body.includes(m)).length;
  console.log(sourceKind, data.outcome, data.code ?? data.extraction_method, body.length,
    long ? found + "/" + markers.length : data.recovery ?? "read");
  if (long && !(ready && data.truncated && body.includes("中间内容省略") && found === markers.length)) {
    process.exitCode = 1;
  }
}
const after = await snapshot();
for (const [kind] of inputs) {
  const lane = after[kind];
  const n = lane.observations - before[kind].observations;
  console.log(kind, "new", n, lane.stage, "comparisons", lane.progress.compared,
    "wins", lane.progress.wins, "losses", lane.progress.losses);
  if (n < 1 || lane.stage === "paused") process.exitCode = 1;
}
