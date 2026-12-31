// Compare policies against the same public HTML. Nothing here reads the
// production store, accepts arbitrary target URLs, or writes policy decisions.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { samples, type Sample } from "../../apps/fetcher/bench/samples.js";
import { regressed, score } from "../../apps/fetcher/bench/score.js";
import { FetcherError } from "../../apps/fetcher/src/errors.js";
import { baseline, execute, observe, programSchema, version } from "../../apps/fetcher/src/hl/program.js";
import { explore } from "../../apps/fetcher/src/hl/trials.js";
import { safeFetch, type AddressResolver } from "../../apps/fetcher/src/safe-fetch.js";
import { classifyDocument, type EvidenceWindows, OMISSION } from "../../packages/content-reader/src/index.js";

const { values } = parseArgs({ options: {
  dns: { type: "string" },
  // Only use with a trusted prior checkout of the same executor.
  previous: { type: "string" },
  reference: { type: "string" },
  policies: { type: "string" },
  program: { type: "string" },
  // Export only numeric evidence geometry for the fixed public cases.
  geometry: { type: "boolean", default: false },
} });
const strategy = programSchema.parse(values.program
  ? JSON.parse(readFileSync(values.program, "utf8")) : explore("generic_web", baseline, {}, []).winner);
const previous: typeof execute | undefined = values.previous
  ? (await import(pathToFileURL(values.previous).href)).execute : undefined;
if (values.previous) assert.equal(typeof previous, "function");
if (values.previous && values.reference) throw Error("choose a previous executor or a reference policy");
const reference = values.reference ? programSchema.parse(JSON.parse(readFileSync(values.reference, "utf8"))) : null;
const policies = values.policies ? Object.entries(JSON.parse(readFileSync(values.policies, "utf8")) as Record<string, unknown>)
  .map(([lane, policy]) => ({ lane, policy: programSchema.parse(policy) })) : [];
if (policies.length > 3 || policies.some(p => !["wechat_official_article", "xiaohongshu", "generic_web"].includes(p.lane))) {
  throw new Error("unexpected comparison set");
}

function resolver(server: string): AddressResolver {
  const dns = new Resolver({ timeout: 2000, tries: 2 });
  dns.setServers([server]);
  return async host => (await dns.resolve4(host)).map(address => ({ address, family: 4 }));
}
const options = values.dns ? { resolveAddresses: resolver(values.dns) } : {};
const plan = samples.filter(s => s.split === "chinese");
const hosts = [...new Set(plan.map(s => new URL(s.url).hostname))];

async function compare(sample: Sample) {
  const { id } = sample;
  for (let attempt = 1; ; attempt++) {
    let raw;
    try {
      raw = await safeFetch(sample.url, "generic_web", "read", options);
    } catch (error) {
      if (!(error instanceof FetcherError)) throw error;
      if (attempt >= 3 || !["timeout", "fetch_failed", "dns_failure"].includes(error.code)) {
        return { id, error: error.code };
      }
      await delay(attempt * 700);
      continue;
    }
    if (raw.status !== 200 || !raw.body) return { id, error: "http_" + raw.status };
    let evidence: EvidenceWindows | undefined;
    const doc = classifyDocument({
      html: raw.body, status: raw.status, finalUrl: raw.finalUrl, sourceKind: "generic_web",
    }, e => { evidence = e; });
    if (!doc.text || doc.kind !== "article") return { id, error: doc.code ?? "empty" };
    const obs = observe("generic_web", doc.text, evidence);
    const base = score(sample, doc);
    const geometry = values.geometry ? {
      length: obs.body.length,
      ranges: obs.ranges.map(s => [s.start, s.end]),
      signals: obs.signals.map(s => [s.op, s.start, s.end, s.covered ? 1 : 0]),
      landmarks: sample.required.map(marker => {
        const positions: [number, number][] = [];
        const body = obs.body.toLowerCase();
        const needle = marker.toLowerCase();
        for (let at = body.indexOf(needle); at >= 0; at = body.indexOf(needle, at + needle.length)) {
          positions.push([at, at + marker.length]);
        }
        return positions;
      }),
    } : undefined;
    const assess = (run: typeof execute, policy = strategy) => {
      const result = run(policy, obs);
      const after = score(sample, { ...doc, text: result.text });
      let cursor = 0;
      for (const excerpt of result.text.split(OMISSION)) {
        const at = obs.body.indexOf(excerpt, cursor);
        assert(at >= cursor, "unknown or reordered evidence");
        cursor = at + excerpt.length;
      }
      assert(result.text.length <= 12000, "budget exceeded");
      return { missing: after.missing, noise: after.noise,
        added: result.rescued, displaced: result.lost, regressed: regressed(base, after) };
    };
    return {
      id, sha256: createHash("sha256").update(raw.body).digest("hex"),
      program: version(strategy), required: base.required, before: base.missing,
      previous: reference ? assess(execute, reference) : previous && assess(previous), candidate: assess(execute), geometry,
      policies: policies.length ? Object.fromEntries(policies.map(({ lane, policy }) =>
        [lane, { id: version(policy), ...assess(execute, policy) }])) : undefined,
    };
  }
}

const results: Awaited<ReturnType<typeof compare>>[] = [];
async function run() {
  let host;
  while ((host = hosts.shift())) {
    for (const [i, s] of plan.entries()) {
      if (new URL(s.url).hostname !== host) continue;
      results[i] = await compare(s);
      await delay(600);
    }
  }
}

await Promise.all([run(), run()]);
for (const row of results) {
  console.log(JSON.stringify(row));
  if (row.error || !row.candidate || row.candidate.regressed || row.candidate.displaced ||
      Object.values(row.policies ?? {}).some(p => p.regressed || p.displaced)) process.exitCode = 1;
}
