import { setTimeout as delay } from "node:timers/promises";
import { createConfiguredAiProvider } from "../../../../packages/ai/src/index.js";
import { advise, control, queueProposals, train } from "./controller.js";
import { laneSchema } from "./program.js";
import { History } from "./store.js";
import { codingRound } from "./coding-round.js";
import { runGateway, SocketWriter } from "./gateway.js";

async function proposalInput() {
  let data = "";
  for await (const chunk of process.stdin) {
    data += chunk;
    if (Buffer.byteLength(data) > 4096) throw new Error("proposal_limit");
  }
  return JSON.parse(data) as unknown;
}

async function main() {
  process.umask(0o077);
  const [cmd = "status", source] = process.argv.slice(2);
  if (cmd === "gateway") return runGateway();
  const writer = new SocketWriter(process.env.NODE_ENV === "test" ? process.env.ATTENTION_HL_TEST_SOCKET : undefined);
  if (cmd === "gateway-health") return writer.health();
  const history = new History(process.env.ATTENTION_HL_DB || "/var/lib/attention-hl/reader.db");
  try {
    if (cmd === "status") return history.summary();
    if (cmd === "history") return history.decisions(laneSchema.parse(source));
    if (cmd === "agent-status") {
      const gateway = await writer.health().catch(() => null);
      return { gateway, budget: history.usage(Date.now()),
        lanes: laneSchema.options.map(lane => {
          const s = history.read(lane);
          const d = history.decisions(lane, 64).find(entry => entry.agent);
          return { lane, stage: s.stage, rounds: s.codingRounds, outcome: s.codingResult,
            tests: s.probes.length, calls: d?.agent.calls.length ?? 0,
            devFixed: d?.agent.chosen?.gain ?? 0, audit: d?.agent.audit ?? null };
        }) };
    }
    if (cmd === "agent-run") {
      if (!(await writer.health()).configured) throw new Error("provider_missing");
      // Keep the handle alive until both edits and the decision commit.
      return await codingRound(history, laneSchema.parse(source), writer, { manual: true });
    }
    if (cmd === "rollback" || cmd === "pause" || cmd === "resume") {
      return control(history, laneSchema.parse(source), cmd, Date.now()).stage;
    }
    if (cmd === "propose") {
      const state = queueProposals(history, laneSchema.parse(source), await proposalInput(), Date.now());
      return { queued: state.proposals.length };
    }
    if (cmd === "train") return train(history, laneSchema.parse(source), Date.now(), true);
    if (cmd !== "supervise") throw new Error("invalid_command");
    const coding = process.env.ATTENTION_HL_CODING === "deepseek";
    if (coding && process.env.ATTENTION_HL_USE_MODEL === "true") throw new Error("ambiguous_provider");
    const provider = process.env.ATTENTION_HL_USE_MODEL === "true" ? createConfiguredAiProvider() : null;
    if (process.env.ATTENTION_HL_USE_MODEL === "true" && !provider) throw new Error("provider_missing");
    const stop = new AbortController();
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => stop.abort());
    while (!stop.signal.aborted) {
      const broker = coding ? await writer.health().catch(() => null) : null;
      for (const lane of laneSchema.options) {
        if (stop.signal.aborted) break;
        if (coding && !history.read(lane).proposals.length) {
          // Never substitute a search-only trial for a missing model round.
          if (broker?.configured && broker.used < 11) {
            try {
              const result = await codingRound(history, lane, writer, { signal: stop.signal });
              if (result) console.log(JSON.stringify({ event: "hl_coding", ...result }));
            } catch { console.warn(JSON.stringify({ event: "hl_coding_error", lane })); }
          }
          continue;
        }
        if (provider) {
          try { await advise(history, lane, provider, Date.now()); }
          catch { console.warn(JSON.stringify({ event: "hl_adviser_unavailable", lane })); }
        }
        const result = train(history, lane, Date.now());
        if (result) console.log(JSON.stringify({ event: "hl_trial", lane, ...result }));
      }
      await delay(60_000, undefined, { signal: stop.signal }).catch(() => {});
    }
    return { status: "stopped" };
  } finally { history.close(); }
}

void main().then(value => console.log(JSON.stringify(value))).catch(() => {
  // Never log provider errors, environment variables, or rejected proposals.
  console.error("HL operation failed. Verify the local volume, command and program schema.");
  process.exitCode = 1;
});
