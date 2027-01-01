import { createServer, request, type IncomingMessage } from "node:http";
import { chmodSync, lstatSync, readFileSync, unlinkSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { DeepSeekWriter, WriterError, modelName, receiptSchema, taskSchema, type Task, type Writer } from "./writer.js";

export const socket = "/var/run/attention-writer/agent.sock";
const secretFile = "/run/secrets/attention_hl_deepseek";
const failure = z.enum(["invalid", "unavailable", "unauthorized", "rate_limited", "budget"]);

// Enforce the cap in the only process that holds a credential as well as
// inside the learner. A process restart must not replenish the allowance.
export class Quota {
  private db: DatabaseSync;
  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec("CREATE TABLE IF NOT EXISTS sent(at INTEGER NOT NULL)");
  }
  used(now: number) {
    return Number(this.db.prepare("SELECT count(*) AS n FROM sent WHERE at>?").get(now - 86_400_000)?.n);
  }
  charge(now: number) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM sent WHERE at<=?").run(now - 86_400_000);
      const allowed = this.used(now) < 12;
      if (allowed) this.db.prepare("INSERT INTO sent(at) VALUES (?)").run(now);
      this.db.exec("COMMIT");
      return allowed;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  close() { this.db.close(); }
}

async function readMessage(stream: IncomingMessage, max: number) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of stream) {
    bytes += chunk.length;
    if (bytes > max) throw new WriterError("invalid");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function gateway(provider: () => Writer | null, quota: Quota) {
  let inFlight = false;
  const server = createServer(async (req, res) => {
    const reply = (status: number, payload: unknown) => {
      if (res.destroyed || res.writableEnded) return;
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(payload));
    };
    try {
      const client = provider();
      if (req.method === "GET" && req.url === "/health") {
        return reply(200, { model: modelName, configured: !!client, used: quota.used(Date.now()) });
      }
      if (req.method !== "POST" || req.url !== "/write") return reply(404, { error: "invalid" });
      if (!client) return reply(503, { error: "unauthorized" });
      const input = taskSchema.parse(await readMessage(req, 12_000));
      if (inFlight) return reply(429, { error: "rate_limited" });
      if (!quota.charge(Date.now())) return reply(429, { error: "budget" });
      inFlight = true;
      const abort = new AbortController();
      res.once("close", () => abort.abort());
      try {
        const result = receiptSchema.parse(await client.write(input, abort.signal));
        return reply(200, result);
      } finally { inFlight = false; }
    } catch (error) {
      return reply(400, { error: error instanceof WriterError ? error.reason : "invalid" });
    }
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 8_000;
  return server;
}

function send(socketPath: string, task?: Task, signal?: AbortSignal): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = AbortSignal.timeout(task ? 80_000 : 3000);
    const req = request({
      socketPath, method: task ? "POST" : "GET", path: task ? "/write" : "/health",
      signal: signal ? AbortSignal.any([timer, signal]) : timer,
      agent: false, headers: { "Content-Type": "application/json" },
    }, async response => {
      try {
        const payload = await readMessage(response, 56_000);
        if (response.statusCode !== 200) {
          const why = failure.safeParse(payload?.error);
          reject(new WriterError(why.success ? why.data : "unavailable"));
        } else resolve(payload);
      } catch { reject(new WriterError("invalid")); }
    });
    req.once("error", () => reject(new WriterError("unavailable")));
    req.end(task ? JSON.stringify(taskSchema.parse(task)) : undefined);
  });
}

export class SocketWriter implements Writer {
  constructor(private readonly path = socket) {}
  async health() {
    return z.object({ model: z.literal(modelName), configured: z.boolean(), used: z.number().int().min(0).max(12) })
      .strict().parse(await send(this.path));
  }
  async write(task: Task, signal: AbortSignal) {
    return receiptSchema.parse(await send(this.path, task, signal));
  }
}

export async function runGateway() {
  const quota = new Quota("/var/lib/attention-writer/budget.sqlite");
  const provider = () => {
    try {
      const secret = readFileSync(secretFile, "utf8").trim();
      return new DeepSeekWriter(secret);
    } catch { return null; }
  };
  const server = gateway(provider, quota);
  const st = lstatSync(socket, { throwIfNoEntry: false });
  if (st?.isSocket()) unlinkSync(socket);
  else if (st) throw new Error("invalid_socket_location");
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socket, () => {
      chmodSync(socket, 0o600);
      console.log(JSON.stringify({ event: "writer_ready", configured: !!provider(), model: modelName }));
    });
    for (const sig of ["SIGTERM", "SIGINT"]) process.once(sig, () => {
      server.close(() => { quota.close(); resolve(); });
    });
  });
}
