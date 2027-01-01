import { programSchema, version, type Lane, type Program } from "./program.js";
import { fresh, type History, rollback } from "./store.js";
import { explore } from "./trials.js";
import { z } from "zod";

export const proposalSchema = z.array(programSchema).min(1).max(8);
const hour = 3_600_000;

export function queueProposals(history: History, lane: Lane, value: unknown, now: number) {
  const proposals = proposalSchema.parse(value);
  return history.change(lane, now, s => {
    if (s.proposals.length) throw new Error("proposal_pending");
    s.proposals = proposals;
    return { reason: "proposal" };
  });
}

export function control(history: History, lane: Lane, action: "rollback" | "pause" | "resume", now: number) {
  return history.change(lane, now, s => {
    if (action === "rollback") return rollback(s, "rollback");
    if (action === "pause") {
      s.stage = "paused";
      s.candidate = null;
      s.progress = fresh();
      return { reason: "paused" };
    }
    if (s.stage !== "paused") throw new Error("not_paused");
    s.stage = s.active.ops.length ? "stable" : "idle";
    s.lastTraining = 0;
    s.progress = fresh();
    return { reason: "resumed" };
  });
}

export function train(history: History, lane: Lane, now: number, force = false) {
  const initial = history.read(lane);
  if (initial.stage !== "stable" && initial.stage !== "idle") return null;
  if (!force && initial.lastTraining && !initial.proposals.length &&
      (initial.sinceTraining < 16 || now - initial.lastTraining < hour)) return null;

  const result = explore(lane, initial.active, initial.faults, initial.rejected.map(version),
    initial.proposals, initial.memory);
  let accepted = false;
  const state = history.change(lane, now, s => {
    // An operator or another trainer might have changed the live policy.
    if (s.revision !== initial.revision) return undefined;
    accepted = true;
    s.round++;
    s.lastTraining = now;
    s.sinceTraining = Math.max(0, s.sinceTraining - initial.sinceTraining);
    s.proposals = [];
    if (result.winner) {
      s.auditedCandidate = null;
      s.candidate = result.winner;
      s.stage = "shadow";
      s.progress = fresh();
    }
    return { reason: result.winner ? "trial" : "no_gain", trials: result.trials };
  });
  return accepted ? { round: state.round, stage: state.stage, candidates: result.trials.length,
    winner: state.candidate && version(state.candidate) } : null;
}

// No raw input, network destination, cookie, or free-form model output can
// enter the store. Providers can suggest programs, never change deployment.
export interface Adviser {
  completeJson(input: { system: string; user: string; signal?: AbortSignal }): Promise<Record<string, unknown>>;
}

export async function advise(history: History, lane: Lane, provider: Adviser, now: number) {
  const state = history.read(lane);
  if (state.proposals.length || !["stable", "idle"].includes(state.stage) ||
      state.sinceTraining < 16 || state.lastAdvice && now - state.lastAdvice < 24 * hour) return false;
  let claimed = false;
  history.change(lane, now, s => {
    if (s.revision === state.revision && s.lastAdvice === state.lastAdvice) {
      s.lastAdvice = now;
      claimed = true;
    }
    return undefined;
  });
  if (!claimed) return false;
  const reply = await provider.completeJson({
    system: "You design constrained Attention reader policies. Output only JSON with a programs array. " +
      "Write five distinct programs, each {ops: ordered distinct strings, context: 96|160|240, picks: 1..4}. " +
      "Available ops: correction, condition, definition, section, measurement recover overlooked passages; " +
      "wxFooter or noteFooter remove an exact trailing control on the matching platform only. " +
      "Order sets priority. Context is additional characters. Picks limits extra passages. " +
      "Compare common missed signals and historical failures. Simplify where safe. No other fields or code.",
    user: JSON.stringify({ lane, current: state.active, faults: state.faults,
      rejected: state.rejected.map(version), previous: history.decisions(lane, 2).map(d =>
        ({ round: d.round, reason: d.reason, evidence: d.evidence })) }),
    signal: AbortSignal.timeout(30_000),
  });
  const candidates: Program[] = proposalSchema.parse(reply.programs);
  if (history.read(lane).revision !== state.revision) return false;
  queueProposals(history, lane, candidates, now);
  return true;
}
