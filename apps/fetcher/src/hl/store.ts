import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { ReadFailureCodeSchema } from "@attention/content-reader-contracts";
import { baseline, laneSchema, operation, programSchema, version, type Lane, type Program } from "./program.js";
import { replaySchema, type Trial } from "./trials.js";
import { testShape, type Assessment } from "./laboratory.js";

const count = z.number().int().nonnegative();
const stage = z.enum(["idle", "shadow", "canary", "stable", "paused"]);
const progress = z.object({ compared: count, wins: count, losses: count, served: count }).strict();
const laneState = z.object({
  format: z.literal(1),
  revision: count,
  round: count,
  stage,
  active: programSchema,
  previous: programSchema.nullable(),
  candidate: programSchema.nullable(),
  rejected: z.array(programSchema).max(16),
  observations: count,
  faults: z.partialRecord(operation, count),
  outcomes: z.partialRecord(z.enum(["article", "skipped", ...ReadFailureCodeSchema.options]), count),
  memory: z.array(replaySchema).max(18),
  progress,
  lastTraining: count,
  sinceTraining: count,
  lastTransition: count,
  lastAdvice: count,
  fallbacks: count,
  proposals: z.array(programSchema).max(8),
  probes: z.array(testShape).max(16).default([]),
  codingRounds: count.default(0),
  codingFailures: count.default(0),
  auditedCandidate: z.string().max(220).nullable().default(null),
  lastCodingAttempt: count.default(0),
  codingResult: z.enum(["none", "pending", "shadow", "no_gain", "rejected", "invalid",
    "unavailable", "unauthorized", "rate_limited", "budget", "stale"]).default("none"),
}).strict().refine(s => (s.stage === "shadow" || s.stage === "canary") === Boolean(s.candidate));

export type LaneState = z.infer<typeof laneState>;
export const fresh = () => ({ compared: 0, wins: 0, losses: 0, served: 0 });
function initial(): LaneState {
  return {
    format: 1, revision: 0, round: 0, stage: "idle", active: baseline, candidate: null,
    previous: null, rejected: [], observations: 0, faults: {}, outcomes: {}, memory: [],
    progress: fresh(), lastTraining: 0, lastTransition: 0, sinceTraining: 0,
    lastAdvice: 0, fallbacks: 0, proposals: [], probes: [], codingRounds: 0, codingFailures: 0,
    lastCodingAttempt: 0, codingResult: "none", auditedCandidate: null,
  };
}

type Reason = "trial" | "no_gain" | "canary" | "promoted" | "regression" | "latency" |
  "runtime_error" | "rollback" | "paused" | "resumed" | "proposal" | "insufficient_gain" |
  "agent_trial" | "agent_rejected" | "agent_error" | "agent_stale";
export interface AgentReport {
  model: string;
  calls: { phase: "draft" | "revise"; promptTokens: number; completionTokens: number;
    model: string; accepted: number; digest: string }[];
  attempts: Assessment[];
  verdict: LaneState["codingResult"];
  chosen?: Assessment;
  audit?: { fixed: number; broken: number; remaining: number;
    landmarks: { hits: number; total: number; lost: string[]; displaced: number } };
}
export interface Decision {
  reason: Reason;
  evidence?: LaneState["progress"];
  trials?: Trial[];
  agent?: AgentReport;
}

// One SQLite file per Fetcher deployment. No cross-service DB credentials.
// Only numbers, allowlisted operations and evaluation fixture IDs are persisted.
export class History {
  private db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA busy_timeout=80; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=64;");
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS lanes (lane TEXT PRIMARY KEY, state TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS decisions (seq INTEGER PRIMARY KEY, lane TEXT NOT NULL, at INTEGER NOT NULL, report TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS coding_dispatches (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, lane TEXT NOT NULL);",
    );
    for (const lane of laneSchema.options) {
      this.db.prepare("INSERT OR IGNORE INTO lanes VALUES (?, ?)").run(lane, JSON.stringify(initial()));
      this.read(lane);
    }
  }

  read(lane: Lane): LaneState {
    const row = this.db.prepare("SELECT state FROM lanes WHERE lane=?").get(lane);
    return laneState.parse(JSON.parse(String(row?.state)));
  }

  // Promotion, evidence, and rollback target become visible in one transaction.
  // Do not run the experiment or a network request inside this transaction.
  change(lane: Lane, now: number, update: (s: LaneState) => Decision | undefined) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const state = this.read(lane);
      const before = { active: version(state.active), candidate: state.candidate && version(state.candidate) };
      const decision = update(state);
      if (decision) {
        state.revision++;
        state.lastTransition = now;
        const report = { ...decision, before, round: state.round, stage: state.stage, active: version(state.active),
          candidate: state.candidate && version(state.candidate) };
        this.db.prepare("INSERT INTO decisions(lane,at,report) VALUES (?,?,?)").run(lane, now, JSON.stringify(report));
        this.db.prepare("DELETE FROM decisions WHERE lane=? AND seq NOT IN (SELECT seq FROM decisions WHERE lane=? ORDER BY seq DESC LIMIT 64)").run(lane, lane);
      }
      this.db.prepare("UPDATE lanes SET state=? WHERE lane=?").run(JSON.stringify(laneState.parse(state)), lane);
      this.db.exec("COMMIT");
      return state;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  decisions(lane: Lane, limit = 8) {
    return this.db.prepare("SELECT seq,at,report FROM decisions WHERE lane=? ORDER BY seq DESC LIMIT ?")
      .all(lane, Math.max(1, Math.min(64, limit)))
      .map(r => ({ seq: Number(r.seq), at: Number(r.at), ...JSON.parse(String(r.report)) }));
  }

  // Charge before sending, including failed requests. A process restart or
  // a second writer cannot recover an already spent dispatch slot.
  reserve(lane: Lane, now: number) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM coding_dispatches WHERE at<=?").run(now - 86_400_000);
      const used = Number(this.db.prepare("SELECT count(*) AS n FROM coding_dispatches").get()?.n);
      if (used < 12) this.db.prepare("INSERT INTO coding_dispatches(at,lane) VALUES (?,?)").run(now, lane);
      this.db.exec("COMMIT");
      return used < 12;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  usage(now: number) {
    const used = Number(this.db.prepare("SELECT count(*) AS n FROM coding_dispatches WHERE at>?").get(now - 86_400_000)?.n);
    return { used, limit: 12, windowHours: 24 };
  }

  summary() {
    return Object.fromEntries(laneSchema.options.map(lane => {
      const { memory, proposals, rejected, probes, ...state } = this.read(lane);
      return [lane, { ...state, cases: memory.length, tests: probes.length, pending: proposals.length, rejected: rejected.map(version) }];
    }));
  }

  close() { this.db.close(); }
}

export function reject(state: LaneState, program: Program) {
  if (program.ops.length) state.rejected = [...state.rejected.slice(-15), program];
}

export function rollback(state: LaneState, reason: Decision["reason"]): Decision {
  const evidence = state.progress;
  if (state.candidate) reject(state, state.candidate);
  else {
    reject(state, state.active);
    state.active = state.previous ?? baseline;
    state.previous = null;
  }
  state.candidate = null;
  state.stage = "paused";
  state.progress = fresh();
  return { reason, evidence };
}
