import { createHash } from "node:crypto";
import { edits, Laboratory, retainProbes, type Assessment } from "./laboratory.js";
import { version, type Lane } from "./program.js";
import { fresh, type History, type AgentReport, type LaneState } from "./store.js";
import { modelName, receiptSchema, taskSchema, WriterError, type Writer, type Task } from "./writer.js";

const hour = 3_600_000;
const initialTraining = (s: LaneState) => s.codingRounds === 0 && !s.candidate?.code;
function allowed(s: LaneState, now: number, manual: boolean) {
  if (s.stage === "canary" || s.stage === "paused" || s.proposals.length) return false;
  if (s.codingResult === "pending" && now - s.lastCodingAttempt < 10 * 60_000) return false;
  if (manual) return true;
  if (s.lastCodingAttempt && now - s.lastCodingAttempt < (s.codingFailures ? 6 : 24) * hour) return false;
  // An unadmitted legacy shadow cannot promote. If a coding attempt did
  // not help, let a new batch of feedback trigger another revision.
  if (s.stage === "shadow" && s.candidate?.code && s.auditedCandidate === version(s.candidate)) return false;
  return initialTraining(s) || s.sinceTraining >= 16;
}

function summarize(a: Assessment) {
  return { code: a.patch.code, test: a.patch.test, fixed: a.gain, broken: a.broken,
    remaining: a.remaining, probeMisses: a.testRemaining, probeFixed: a.testFixed,
    publicLosses: a.publicLosses, eligible: a.eligible, failures: a.failures };
}

// No raw model response, free-form rationale, URL, title, ID or HTML is kept.
// Only grammar-checked patches, tests and evaluation facts survive a turn.
export async function codingRound(history: History, lane: Lane, writer: Writer, options: {
  now?: () => number; manual?: boolean; signal?: AbortSignal;
} = {}) {
  const clock = options.now ?? Date.now;
  const started = clock();
  const manual = options.manual === true;
  const signal = options.signal ?? new AbortController().signal;
  if (!allowed(history.read(lane), started, manual) || history.usage(started).used > 10) return null;
  let owner = false;
  const before = history.change(lane, started, state => {
    if (allowed(state, started, manual)) {
      owner = true;
      state.lastCodingAttempt = started;
      state.codingResult = "pending";
    }
    return undefined;
  });
  if (!owner) return null;
  const report: AgentReport = { model: modelName, calls: [], attempts: [], verdict: "no_gain" };
  const failures = before.rejected.map(version);
  const lab = new Laboratory(lane, before.active, before.candidate, before.memory,
    before.faults, before.probes, failures);
  const rejects = before.rejected.flatMap(p => p.code ? [p.code] : []).slice(-4);
  const prior = history.decisions(lane, 6).flatMap(d => {
    const a = d.agent as AgentReport | undefined;
    return a ? a.attempts.slice(0, 2) : [];
  }).slice(0, 2);
  let invalid = false;
  let lastError = false;
  let result: ReturnType<Laboratory["finalize"]> = null;
  const owns = (state: LaneState) => state.revision === before.revision &&
    state.lastCodingAttempt === started && state.codingResult === "pending";
  try {
    for (const phase of ["draft", "revise"] as const) {
      if (signal.aborted || !owns(history.read(lane))) throw new WriterError("unavailable");
      const input: Task = taskSchema.parse({
        phase, lane, seed: lab.seed, experiments: lab.feedback,
        feedback: { eligibleGaps: before.sinceTraining, faults: before.faults,
          wins: before.progress.wins, losses: before.progress.losses, fallbacks: before.fallbacks,
          accessStops: (before.outcomes.login_required ?? 0) + (before.outcomes.verification_required ?? 0) +
            (before.outcomes.access_denied ?? 0) + (before.outcomes.source_not_found ?? 0),
          pastRejections: failures.length, devMisses: lab.reference.size },
        prior: (phase === "draft" ? prior : report.attempts).slice(-4).map(summarize),
        rejected: rejects, repairFormat: invalid,
      });
      if (!history.reserve(lane, clock())) throw new WriterError("budget");
      const receipt = receiptSchema.parse(await writer.write(input, signal));
      const call = { phase, promptTokens: receipt.promptTokens, completionTokens: receipt.completionTokens,
        model: receipt.model, accepted: 0,
        digest: createHash("sha256").update(receipt.raw).digest("hex") };
      report.calls.push(call);
      let parsed;
      try { parsed = edits.safeParse(JSON.parse(receipt.raw)); } catch { parsed = undefined; }
      invalid = !parsed?.success;
      if (!parsed?.success) {
        if (phase === "revise") throw new WriterError("invalid");
        continue;
      }
      for (const patch of parsed.data.patches) {
        if (report.attempts.some(a => JSON.stringify(a.patch) === JSON.stringify(patch))) continue;
        report.attempts.push(lab.assess(patch));
        call.accepted++;
      }
    }
    if (signal.aborted) throw new WriterError("unavailable");
    if (!report.attempts.length) throw new WriterError("invalid");
    result = lab.finalize(report.attempts);
    if (result) {
      report.chosen = result.best;
      report.audit = { fixed: result.holdout.fixed.length, broken: result.holdout.broken.length,
        remaining: result.holdout.missed.length, landmarks: result.landmarks };
      report.verdict = result.passed ? "shadow" : "rejected";
    }
  } catch (error) {
    lastError = true;
    report.verdict = error instanceof WriterError ? error.reason : "invalid";
  }
  const finished = clock();
  history.change(lane, finished, state => {
    if (!owns(state)) {
      report.verdict = "stale";
      if (state.lastCodingAttempt !== started || state.codingResult !== "pending") return undefined;
      state.codingResult = "stale";
      return { reason: "agent_stale", agent: report };
    }
    state.codingResult = report.verdict;
    if (lastError) {
      state.codingFailures++;
      return { reason: "agent_error", agent: report };
    }
    state.codingRounds++;
    state.codingFailures = 0;
    state.round++;
    state.lastTraining = finished;
    state.sinceTraining = Math.max(0, state.sinceTraining - before.sinceTraining);
    if (!result?.passed) return { reason: "agent_rejected", agent: report };
    const evidence = state.progress;
    state.probes = retainProbes(state.probes, result.best.patch.test);
    state.candidate = result.program;
    state.auditedCandidate = version(result.program);
    state.stage = "shadow";
    state.progress = fresh();
    return { reason: "agent_trial", evidence, agent: report };
  });
  return { lane, model: modelName, verdict: report.verdict, calls: report.calls.length,
    programs: report.attempts.length, chosen: report.chosen?.id ?? null,
    devFixed: report.chosen?.gain ?? 0, audit: report.audit ?? null };
}
