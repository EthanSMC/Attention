// Run through docker compose exec -T fetcher. Only bounded counters leave the container.
const origin = "http://127.0.0.1:4100";
const api = origin + "/v1/hl/status";
const options = {headers: {authorization: "Bearer " + process.env.FETCHER_SHARED_SECRET}, signal: AbortSignal.timeout(10000)};
if ((await fetch(api)).status !== 401) throw Error("HL status must be private");
const res = await fetch(api, options);
if (!res.ok) throw Error("status unavailable");
const snapshot = await res.json();
if (snapshot.mode !== "auto" || snapshot.errors !== 0) throw Error("HL disabled or degraded");
for (const lane of ["generic_web", "wechat_official_article", "xiaohongshu"]) {
  const s = snapshot.lanes[lane];
  if (!s?.round || !["stable", "shadow", "canary", "idle"].includes(s.stage)) throw Error("no active experiment");
  console.log(lane, "round", s.round, s.stage, "observations", s.observations,
    "wins", s.progress.wins, "losses", s.progress.losses);
}
