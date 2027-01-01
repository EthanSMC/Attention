import { createHash } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { classifyDocument, type ClassifyDocumentInput } from "@attention/content-reader";
import { FetcherError } from "../src/errors.js";
import { safeFetch, type AddressResolver } from "../src/safe-fetch.js";
import { samples, type Sample } from "./samples.js";
import { regressed, score, summarize } from "./score.js";

const { values } = parseArgs({ options: {
  split: { type: "string", default: "development" },
  baseline: { type: "string" },
  dns: { type: "string" },
  only: { type: "string", multiple: true },
} });
const selected = samples.filter(s => s.split === values.split && (!values.only || values.only.includes(s.id)));
if (!selected.length || (values.only && selected.length !== new Set(values.only).size)) {
  throw new Error("Choose development, holdout or chinese and use only sample IDs from that split");
}

// The optional baseline is a trusted local checkout of document-classifier.ts.
const baseline: typeof classifyDocument | undefined = values.baseline
  ? (await import(pathToFileURL(values.baseline).href)).classifyDocument
  : undefined;
if (values.baseline && typeof baseline !== "function") throw new Error("Missing baseline classifier");

// This option only affects this diagnostic process. All resolved addresses,
// redirects, the pinned peer and response sizes are still checked by safeFetch.
function dnsServer(server: string): AddressResolver {
  const resolver = new Resolver({ timeout: 2_000, tries: 2 });
  resolver.setServers([server]);
  return async hostname => (await resolver.resolve4(hostname)).map(address => ({ address, family: 4 }));
}
const options = values.dns ? { resolveAddresses: dnsServer(values.dns) } : {};

function measure(reader: typeof classifyDocument, sample: Sample, input: ClassifyDocumentInput) {
  const start = performance.now();
  const result = reader(input);
  const ms = Math.round((performance.now() - start) * 100) / 100;
  return { score: { ...score(sample, result), ms }, text: result.text };
}

async function compare(sample: Sample, index: number) {
  const id = sample.id;
  for (let attempt = 1; ; attempt++) {
    let result;
    try {
      result = await safeFetch(sample.url, "generic_web", "read", options);
    } catch (error) {
      if (!(error instanceof FetcherError)) throw error;
      if (attempt >= 3 || !["dns_failure", "fetch_failed", "timeout"].includes(error.code)) {
        return { id, attempt, error: error.code };
      }
      await sleep(500 * attempt);
      continue;
    }
    if (result.status !== 200 || !result.body) return { id, attempt, error: `http_${result.status}` };
    const input = { html: result.body, status: result.status, finalUrl: result.finalUrl, sourceKind: "generic_web" } as const;
    // Alternate order to spread warm-up costs. Never refetch between readers.
    const first = baseline && index % 2 === 0 ? measure(baseline, sample, input) : undefined;
    const after = measure(classifyDocument, sample, input);
    const before = first ?? (baseline && measure(baseline, sample, input));
    return {
      id, attempt, sha256: createHash("sha256").update(input.html).digest("hex"),
      changed: before && before.text !== after.text, before: before?.score, after: after.score,
    };
  }
}

// At most three sites at once, one request per site at a time.
const sites = [...new Set(selected.map(s => new URL(s.url).hostname))];
const results: Awaited<ReturnType<typeof compare>>[] = [];
async function worker() {
  let host;
  while ((host = sites.shift())) {
    for (const [i, sample] of selected.entries()) {
      if (new URL(sample.url).hostname !== host) continue;
      results[i] = await compare(sample, i);
      await sleep(500);
    }
  }
}
await Promise.all([worker(), worker(), worker()]);

const errors = results.filter(row => row.error);
const regressions = results.filter(row => row.before && regressed(row.before, row.after)).map(row => row.id);
const output = {
  split: values.split, planned: selected.length, unavailable: errors.length,
  before: baseline && summarize(results.flatMap(row => row.before ?? [])),
  after: summarize(results.flatMap(row => row.after ?? [])),
  regressions, results,
};
console.log(JSON.stringify(output));
if (errors.length || regressions.length) process.exitCode = 1;
