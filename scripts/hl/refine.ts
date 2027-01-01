// Operator review for a failed development round. Evaluate smaller subprograms
// and ask for one focused rewrite only if deletion alone cannot help. A
// rejected holdout must never be reused for tuning.
import { createHash } from "node:crypto";
import { edits, Laboratory, retainProbes, type Assessment, type Patch } from "../../apps/fetcher/src/hl/laboratory.js";
import { laneSchema, version, type Lane } from "../../apps/fetcher/src/hl/program.js";
import { modelName, receiptSchema, taskSchema, WriterError, type Writer } from "../../apps/fetcher/src/hl/writer.js";
import { History, fresh, type AgentReport } from "../../apps/fetcher/src/hl/store.js";
import { SocketWriter } from "../../apps/fetcher/src/hl/gateway.js";

function smaller(lab: Laboratory, inputs: Patch[]) {
  const eligible = new Map<string, Assessment>();
  const seen = new Set<string>();
  for (const p of inputs) {
    for (let bits = 1; bits < 1 << p.code.length; bits++) {
      const code = p.code.filter((_, i) => bits & 1 << i);
      const item = { code, test: p.test };
      const key = JSON.stringify(item);
      if (seen.has(key)) continue;
      seen.add(key);
      const a = lab.assess(item);
      if (!a.eligible) continue;
      const removed = p.code.length - code.length;
      const prev = eligible.get(a.id);
      if (!prev || prev.removed > removed) eligible.set(a.id, { ...a, removed });
    }
  }
  return [...eligible.values()].sort((a, b) => b.gain - a.gain ||
    a.patch.code.length - b.patch.code.length).slice(0, 8);
}

export async function review(history: History, lane: Lane, writer: Writer, requestRewrite = false) {
  const now = Date.now();
  const source = history.decisions(lane, 1)[0];
  if (!source || source.reason !== "agent_rejected" || source.agent?.verdict !== "no_gain" ||
      source.agent?.audit || source.agent?.model !== modelName || source.agent?.reviewOf ||
      now - source.at > 86_400_000) throw new Error("no eligible development-only record");
  const original = source.agent as AgentReport;
  if (original.attempts.length > 8 || original.calls.length !== 2) throw new Error("unexpected batch");
  const patches = original.attempts.map(a => edits.parse({ patches: [a.patch] }).patches[0]!);
  const snapshot = history.read(lane);
  if (snapshot.stage !== "shadow" || !snapshot.candidate || snapshot.candidate.code ||
      version(snapshot.candidate) !== source.candidate || snapshot.codingResult !== "no_gain" ||
      snapshot.round !== source.round || snapshot.proposals.length) throw new Error("state changed");
  const lab = new Laboratory(lane, snapshot.active, snapshot.candidate, snapshot.memory, snapshot.faults,
    snapshot.probes, snapshot.rejected.map(version));
  let choices = smaller(lab, patches);
  if (!choices.length && !requestRewrite) return { lane, status: "rewrite_needed" };
  const audit: AgentReport & { reviewOf: number; mode: string; rewrites: Assessment[] } = {
    reviewOf: source.seq, mode: "deletion", model: modelName, calls: [], attempts: [], rewrites: [], verdict: "no_gain",
  };
  history.change(lane, now, s => {
    if (s.revision !== snapshot.revision || s.codingResult !== "no_gain") throw new Error("stale review");
    s.codingResult = "pending";
    s.lastCodingAttempt = now;
    return undefined;
  });
  let winner: ReturnType<Laboratory["finalize"]> = null;
  try {
    if (!choices.length) {
      audit.mode = "revision";
      const attempts = patches.map(p => lab.assess(p)).sort((a, b) => b.gain - a.gain);
      const task = taskSchema.parse({
        phase: "revise", lane, seed: lab.seed, experiments: lab.feedback,
        feedback: { eligibleGaps: snapshot.sinceTraining, faults: snapshot.faults,
          wins: snapshot.progress.wins, losses: snapshot.progress.losses, fallbacks: snapshot.fallbacks,
          accessStops: (snapshot.outcomes.verification_required ?? 0) + (snapshot.outcomes.source_not_found ?? 0),
          pastRejections: attempts.length, devMisses: lab.reference.size },
        prior: attempts.slice(0, 4).map(a => ({
          ...a.patch, fixed: a.gain, broken: a.broken, remaining: a.remaining, publicLosses: a.publicLosses,
          probeFixed: a.testFixed, probeMisses: a.testRemaining, eligible: a.eligible, failures: a.failures,
        })),
        rejected: attempts.slice(0, 4).map(a => a.patch.code), repairFormat: false,
      });
      if (history.read(lane).revision !== snapshot.revision) throw new WriterError("unavailable");
      if (!history.reserve(lane, Date.now())) throw new WriterError("budget");
      const response = receiptSchema.parse(await writer.write(task, AbortSignal.timeout(82_000)));
      const dispatch = { phase: "revise" as const, promptTokens: response.promptTokens,
        completionTokens: response.completionTokens, model: response.model, accepted: 0,
        digest: createHash("sha256").update(response.raw).digest("hex") };
      audit.calls.push(dispatch);
      const revision = edits.parse(JSON.parse(response.raw));
      dispatch.accepted = revision.patches.length;
      audit.rewrites = revision.patches.map(p => lab.assess(p));
      choices = smaller(lab, revision.patches);
      if (!choices.length) {
        // Simplify overly restrictive guards against the SAME probes. Never
        // relax scoring, required markers, rollout or safety thresholds.
        audit.mode = "revision_and_guard_simplification";
        const reduced = [...patches, ...revision.patches].flatMap(p =>
          p.code.filter(s => s.startsWith("when ")).map(s => ({
            test: p.test, code: [s.replace(/ (middle|tail|lead|all) [1-8] take /u, " all 1 take ")],
          })));
        choices = smaller(lab, reduced);
      }
    }
    audit.attempts = choices;
    winner = lab.finalize(choices);
    if (winner) {
      audit.chosen = winner.best;
      audit.audit = { fixed: winner.holdout.fixed.length, broken: winner.holdout.broken.length,
        remaining: winner.holdout.missed.length, landmarks: winner.landmarks };
      audit.verdict = winner.passed ? "shadow" : "rejected";
    }
  } catch (e) {
    audit.verdict = e instanceof WriterError ? e.reason : "invalid";
  }
  history.change(lane, Date.now(), s => {
    if (s.revision !== snapshot.revision || s.lastCodingAttempt !== now || s.codingResult !== "pending") {
      audit.verdict = "stale";
      if (s.lastCodingAttempt !== now || s.codingResult !== "pending") return undefined;
      s.codingResult = "stale";
      return { reason: "agent_stale", agent: audit };
    }
    s.codingResult = audit.verdict;
    if (!["no_gain", "shadow", "rejected"].includes(audit.verdict)) {
      s.codingFailures++;
      return { reason: "agent_error", agent: audit };
    }
    if (audit.calls.length) s.codingRounds++;
    s.round++;
    s.lastTraining = Date.now();
    s.sinceTraining = Math.max(0, s.sinceTraining - snapshot.sinceTraining);
    if (!winner?.passed) return { reason: "agent_rejected", agent: audit };
    const evidence = s.progress;
    s.candidate = winner.program;
    s.auditedCandidate = version(winner.program);
    s.probes = retainProbes(s.probes, winner.best.patch.test);
    s.progress = fresh();
    s.stage = "shadow";
    return { reason: "agent_trial", evidence, agent: audit };
  });
  return { lane, status: audit.verdict, mode: audit.mode, calls: audit.calls.length,
    selected: audit.chosen?.id, audit: audit.audit };
}

async function main() {
  const h = new History("/var/lib/attention-hl/reader.db");
  try {
    const writer = new SocketWriter();
    const health = await writer.health();
    if (!health.configured || health.model !== modelName) throw new Error("gateway unavailable");
    return await review(h, laneSchema.parse(process.argv[2]), writer, process.argv[3] === "--allow-rewrite");
  } finally { h.close(); }
}

if (process.env.NODE_ENV === "production") {
  void main().then(result => console.log(JSON.stringify(result))).catch(() => {
    console.error("Review skipped: check history, eligibility and model status.");
    process.exitCode = 1;
  });
}
