// Replay pinned public HTML only. Caller provides a local directory of
// numbered fixtures. No script on the page runs, and no body is logged.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { classifyDocument, type EvidenceWindows } from "../../packages/content-reader/src/index.js";
import { execute, observe, programSchema, version } from "../../apps/fetcher/src/hl/program.js";

const [manifest, directory, policies] = process.argv.slice(2);
if (!manifest || !directory || !policies) throw Error("expected manifest, local fixtures and approved programs");
const rows = readFileSync(manifest, "utf8").trim().split("\n").map(s => JSON.parse(s));
const set = JSON.parse(readFileSync(policies, "utf8"));
assert.equal(rows.length, 19);
for (const [i, row] of rows.entries()) {
  const file: Buffer = readFileSync(join(directory, String(i) + ".html"));
  const sha256: string = createHash("sha256").update(file).digest("hex");
  assert.equal(sha256, row.sha256);
  const html = file.toString("utf8");
  const wx = row.source === "wx";
  const kind = wx ? "wechat_official_article" : "xiaohongshu";
  const policy = programSchema.parse(set[kind]);
  const id = /data-note-id=["']([a-z0-9_-]+)["']/iu.exec(html)?.[1] ??
    /<link[^>]+(?:explore\/|discovery\/item\/)([a-z0-9_-]+)/iu.exec(html)?.[1] ?? "sample";
  const finalUrl = wx ? "https://mp.weixin.qq.com/s/test" : "https://www.xiaohongshu.com/explore/" + id;
  let windows: EvidenceWindows | undefined;
  const doc = classifyDocument({ html, finalUrl, status: 200, sourceKind: kind }, x => { windows = x; });
  const before = doc.text;
  const result = before ? execute(policy, observe(kind, before, windows)) : null;
  const status = doc.code ?? doc.kind;
  const same = (result?.text ?? null) === (before ?? null);
  const length = (before ?? "").replace(/\s+/gu, "").length;
  const passed = status === row.current && length === row.textLengthSansWhitespace && same;
  console.log(JSON.stringify({ i, source: row.source, sha256, policy: version(policy), status,
    length, same, passed }));
  if (!passed) process.exitCode = 1;
}
