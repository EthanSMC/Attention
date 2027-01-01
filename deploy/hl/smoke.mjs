// Inside the fetcher. Check only private health and the reader schema.
import assert from "node:assert/strict";
const url = "http://127.0.0.1:4100/v1/hl/status";
const options = { signal: AbortSignal.timeout(5000) };
assert((await fetch(url, options)).status === 401, "unprotected status");
const headers = { authorization: "Bearer " + process.env.FETCHER_SHARED_SECRET };
const res = await fetch(url, { ...options, headers });
assert(res.ok, "status endpoint unavailable");
const data = await res.json();
assert(data.requireAgentCode && data.mode === "auto" && data.errors === 0, "unexpected reader mode");
for (const name of ["wechat_official_article", "xiaohongshu", "generic_web"]) {
  const lane = data.lanes[name];
  assert(lane && lane.round > 0, "missing existing learning history");
  assert(Number.isInteger(lane.codingRounds) && Number.isInteger(lane.tests), "new state unavailable");
  console.log(name, lane.stage, "reads", lane.observations, "coding", lane.codingResult);
}
