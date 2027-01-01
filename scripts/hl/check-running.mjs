// Run inside the production fetcher with stdin. No account, model or DB calls.
// All samples are public and fixed; never emit their text or response metadata.
const local = "http://127.0.0.1:4100";
const secret = process.env.FETCHER_SHARED_SECRET;
if (!secret || secret.length < 32) throw new Error("missing internal credentials");
const headers = { "content-type": "application/json", authorization: "Bearer " + secret };

async function status() {
  const response = await fetch(local + "/v1/hl/status", { headers, signal: AbortSignal.timeout(5000) });
  const report = await response.json();
  if (report.mode !== "auto" || report.errors || !report.lanes) throw new Error("learning not ready");
  return report.lanes;
}

const samples = [
  ["overview", "https://www.python.org/about/", ["Getting Started", "Friendly & Easy to Learn", "Applications", "Open-source"]],
  ["chinese", "https://docs.python.org/zh-cn/3/tutorial/classes.html", ["类定义语法", "生成器表达式", "中间内容省略"]],
];
const before = await status();
let successes = 0;
for (const [id, url, markers] of samples) {
  const res = await fetch(local + "/v1/read", {
    method: "POST", headers, signal: AbortSignal.timeout(15000),
    body: JSON.stringify({ request_ref: "release-" + id, attempt_ref: "public-static", url, sourceKind: "generic_web" }),
  });
  if (!res.ok) throw new Error("reader unavailable");
  const data = await res.json();
  const body = data.temporary_text ?? "";
  const found = markers.filter(m => body.includes(m)).length;
  const ok = data.outcome === "ready" && body.length <= 12000 && found === markers.length &&
    (id === "overview" ? !/Latest News|Upcoming Events/u.test(body) : data.truncated === true);
  if (ok) successes++;
  console.log(id, data.outcome, data.code ?? data.extraction_method, found + "/" + markers.length);
}
const after = await status();
console.log("observed", after.generic_web.observations - before.generic_web.observations, "passed", successes);
for (const [lane, s] of Object.entries(after)) {
  console.log(lane, "round", s.round, s.stage, "compared", s.progress.compared, "losses", s.progress.losses);
}
if (successes !== samples.length || after.generic_web.observations - before.generic_web.observations < samples.length) {
  process.exitCode = 1;
}
