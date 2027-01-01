import { createHash, randomBytes } from "node:crypto";
import { type EvidenceWindows } from "@attention/content-reader";
import type { ReadResult, SourceKind } from "@attention/content-reader-contracts";
import { execute, observe, version, type Lane, type Selection } from "./program.js";
import { fresh, type History, reject, rollback, type LaneState } from "./store.js";
import { geometry } from "./trials.js";

export type Mode = "shadow" | "auto";
export interface DeploymentGate {
  shadow: number;
  canary: number;
  wins: number;
  percent: number;
  maxMs: number;
}
const defaults: DeploymentGate = { shadow: 24, canary: 12, wins: 3, percent: 10, maxMs: 50 };

function remember(state: LaneState, reading: ReturnType<typeof observe>, choice: Selection) {
  const missed = reading.signals.filter((signal, i) => !signal.covered && !choice.saved.includes(i));
  const signals = new Set(missed.map(m => m.op));
  if (reading.footer && !choice.removedFooter) signals.add(reading.footer.op);
  if (!signals.size) return;
  for (const op of signals) state.faults[op] = (state.faults[op] ?? 0) + 1;
  state.sinceTraining++;
  const shape = geometry(reading);
  if (shape && !state.memory.some(m => JSON.stringify(m) === JSON.stringify(shape))) {
    state.memory = [...state.memory.slice(-17), shape];
  }
}

export class ReaderLearning {
  private salt = randomBytes(24);
  private seen = new Map<Lane, Set<string>>();
  private errors = 0;
  constructor(private history: History, private mode: Mode, private gate: DeploymentGate = defaults,
    private clock: () => number = Date.now, private elapsed: () => number = performance.now.bind(performance),
    private requireAgentCode = false) {}

  status() {
    return { mode: this.mode, errors: this.errors, limits: this.gate, requireAgentCode: this.requireAgentCode,
      lanes: this.history.summary() };
  }

  // Return the original, previously validated result whenever learning is
  // unavailable. Never retry a URL, revive a blocked page, or change metadata.
  apply(kind: SourceKind, result: ReadResult, windows?: EvidenceWindows): ReadResult {
    if (kind === "douyin") return result;
    const lane = kind;
    const now = this.clock();
    try {
      const ready = result.outcome === "ready";
      const outcome = ready ? "article" : result.outcome === "skipped" ? "skipped" : result.code;
      const body = ready ? result.temporary_text : "";
      const snapshot = this.history.read(lane);
      const start = this.elapsed();
      const obs = ready && (windows || lane !== "generic_web") ? observe(lane, body, windows) : null;
      let answer = body;
      const eligible = obs && (obs.footer || obs.signals.some(s => !s.covered));
      const key = eligible ? createHash("sha256").update(this.salt).update(obs.body).digest("hex") : null;
      const seen = this.seen.get(lane) ?? new Set<string>();
      this.seen.set(lane, seen);
      const unique = key !== null && !seen.has(key);
      const bucket = key ? parseInt(key.slice(0, 8), 16) % 100 : 100;
      // Run the pure programs outside the write transaction. Discard results
      // on a concurrent operator change, including an emergency pause.
      const active = eligible ? execute(snapshot.active, obs) : null;
      const challenger = eligible && snapshot.candidate ? execute(snapshot.candidate, obs) : null;
      const slow = this.elapsed() - start > this.gate.maxMs;
      this.history.change(lane, now, state => {
        state.observations++;
        state.outcomes[outcome] = (state.outcomes[outcome] ?? 0) + 1;
        if (state.revision !== snapshot.revision || !obs || !active || !key) return undefined;
        if (unique) remember(state, obs, active);

        if (slow || active.lost) {
          state.fallbacks++;
          // If the deployed program failed during an experiment, remove
          // both the experiment and the failing program before serving again.
          if (state.candidate && state.active.ops.length) {
            reject(state, state.candidate);
            state.candidate = null;
          }
          if (state.candidate || state.active.ops.length) return rollback(state, slow ? "latency" : "regression");
          return undefined;
        }
        if (this.mode === "auto" && active.rescued) answer = active.text;
        if (!challenger || !state.candidate) return undefined;
        const progress = state.progress;
        const worse = challenger.lost || active.saved.some(id => !challenger.saved.includes(id));
        if (worse) {
          progress.losses++;
          state.fallbacks++;
          return rollback(state, "regression");
        }
        const eligibleForRelease = !this.requireAgentCode ||
          Boolean(state.candidate.code && state.auditedCandidate === version(state.candidate));
        const live = eligibleForRelease && state.stage === "canary" && this.mode === "auto" && bucket < this.gate.percent;
        if (live && challenger.rescued) answer = challenger.text;
        if (!unique || (state.stage === "canary" && !live)) return undefined;
        progress.compared++;
        if (live) progress.served++;
        if (challenger.rescued > active.rescued) progress.wins++;
        const minimum = state.stage === "shadow" ? this.gate.shadow : this.gate.canary;
        if (!eligibleForRelease || this.mode !== "auto" || progress.compared < minimum) return undefined;
        if (progress.wins < this.gate.wins) {
          if (progress.compared < minimum * 3) return undefined;
          return rollback(state, "insufficient_gain");
        }
        state.progress = fresh();
        if (state.stage === "shadow") {
          state.stage = "canary";
          return { reason: "canary", evidence: progress };
        }
        state.previous = state.active;
        state.active = state.candidate;
        state.candidate = null;
        state.stage = "stable";
        state.sinceTraining = 0;
        return { reason: "promoted", evidence: progress };
      });
      if (key && unique) {
        if (seen.size >= 4096) seen.delete(seen.values().next().value!);
        seen.add(key);
      }
      return result.outcome === "ready" && answer !== body ? { ...result, temporary_text: answer } : result;
    } catch {
      this.errors++;
      return result;
    }
  }
}
