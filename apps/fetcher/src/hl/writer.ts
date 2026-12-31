import { z } from "zod";
import { laneSchema, operation, programSchema } from "./program.js";
import { policySource } from "./policy-code.js";
import { testShape } from "./laboratory.js";

export const modelName = "deepseek-flash";
export const endpoint = "https://api.deepseek.com/chat/completions";
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const diagnosis = z.object({
  id: z.string().regex(/^(?:geometry-[0-9]+|article-[0-9]+|anchor|quote|short|footer)$/u).max(32),
  events: z.array(z.object({
    op: operation, percent: z.number().int().min(0).max(100),
    state: z.enum(["already", "saved", "missed"]),
  }).strict()).max(8),
}).strict();
const finding = z.object({
  code: policySource, test: testShape, fixed: count, broken: count, remaining: count,
  probeMisses: count, probeFixed: count, publicLosses: count, eligible: z.boolean(),
  failures: z.array(z.string().regex(/^[a-z0-9/-]{1,48}$/u)).max(6),
}).strict();

// The gateway rejects arbitrary text, instructions, endpoint/model overrides,
// identifiers, raw article data and changes to the evaluator or live rollout.
export const taskSchema = z.object({
  lane: laneSchema,
  phase: z.enum(["draft", "revise"]),
  seed: programSchema,
  feedback: z.object({
    eligibleGaps: count, faults: z.partialRecord(operation, count),
    wins: count, losses: count, fallbacks: count,
    accessStops: count, pastRejections: count, devMisses: count,
  }).strict(),
  experiments: z.array(diagnosis).max(10),
  prior: z.array(finding).max(4),
  rejected: z.array(policySource).max(4),
  repairFormat: z.boolean(),
}).strict();
export type Task = z.infer<typeof taskSchema>;
export const receiptSchema = z.object({
  // The API may report the public alias or the corresponding dated release.
  model: z.string().regex(/^(?:deepseek-flash|deepseek-v4\.1-flash(?:-[0-9]{4,8})?)$/iu),
  promptTokens: count, completionTokens: count,
  raw: z.string().min(1).max(12_000),
}).strict();
export type Receipt = z.infer<typeof receiptSchema>;
export type Failure = "invalid" | "unavailable" | "unauthorized" | "rate_limited" | "budget";
export class WriterError extends Error {
  constructor(readonly reason: Failure) { super(reason); }
}
export interface Writer {
  write(task: Task, signal: AbortSignal): Promise<Receipt>;
}

export const instructions = [
  "You are the coding agent for an extractive Chinese article reader. You have two turns. Write executable reader policy code AND a regression test. Return one JSON object only.",
  'Schema: {"patches":[{"code":["<statement>"],"test":{"blocks":38,"points":[["condition",12],["condition",39],["condition",83]]}}]}. Produce 2-3 distinct alternatives. Do not use markdown or other keys.',
  "The baseline covers excerpts at start, around 25%, 50%, 75%, and end. Seed.ops rescues one missing occurrence per role up to seed.picks. You replace ONLY seed.code. It runs after seed.ops on uncovered signals, within 12000 UTF-16 units. Protect the old evidence. Each extra selection costs context, so simplify.",
  "Each code array contains 1-6 unique statements. EXACT single-space syntax: when ROLE ZONE N take K width W score EXPR",
  "On wechat_official_article and xiaohongshu, include a second short-text instruction: trim CONTROL after MIN. CONTROL must be wxFooter for WeChat, noteFooter for Xiaohongshu. MIN is 24, 32, 48 or 64 characters of retained prose. Only an exact double UI footer after a sentence may be removed. Do not trim generic_web. Always include a long-text policy and test too.",
  "ROLE = any, correction, condition, definition, section or measurement. ZONE = all, lead, middle or tail (thirds). Filter to REMAINING signals of that role and zone. If at least N remain, greedily take up to K highest scoring, recomputing after every pick. At most 4 extra selections total.",
  "N = integer 1..8, K = 1..4, W = one of 64, 96, 128, 160. EXPR = sum of 1..6 signed terms. Term syntax 1*pos or -2*count. No spaces, no decimals. First term has no leading plus. Features cannot repeat. Integer coefficients 1 to 9.",
  "Features: pos = percent from start, spread = distance from already selected spans, density = number of adjacent signals, count = same-role frequency, rare = inverse frequency, edge = distance from center, first and last = indicators. Syntax example only: when measurement middle 2 take 1 width 128 score 2*last-1*pos",
  "Your test is synthetic. blocks = integer 28..72 thousand characters. points = 2..5 pairs of [role,percent], ascending and at least 3 apart, percent 1..99; 'any' not allowed. Use repeated roles in gaps (e.g. 12, 37, 61, 86). Each test must fail on the seed then pass on your patch. You cannot set expected outputs.",
  "Read experiments and feedback. 'already' signals are in the basic excerpts. 'saved' are rescued by the seed. Recover 'missed' without losing any retained signal. Keep blocked or private content unavailable. Do not repeat rejected policies. An independent judge evaluates unseen cases after the final turn.",
  "publicLosses counts dropped public-benchmark landmarks or displaced signals. For any loss, reduce width, lower the number of picks, or narrow the guard. Include a compact alternative that solves repeated omissions.",
  "For revise: inspect prior outcomes, diagnose failures, produce improved or simpler alternatives and new adversarial tests. Preserve successful behavior. If repairFormat is true, fix invalid JSON or instruction syntax.",
].join("\n");

async function readBounded(res: Response) {
  if (!res.body) throw new WriterError("invalid");
  const stream = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const part = await stream.read();
      if (part.done) break;
      total += part.value.length;
      if (total > 96_000) throw new WriterError("invalid");
      chunks.push(part.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally {
    await stream.cancel().catch(() => {});
  }
}

export class DeepSeekWriter implements Writer {
  constructor(private readonly key: string, private readonly transport: typeof fetch = fetch) {
    if (!key || /\s/u.test(key) || key.length > 512 || key.length < 16) throw new WriterError("unauthorized");
  }
  async write(task: Task, signal: AbortSignal): Promise<Receipt> {
    const user = JSON.stringify(taskSchema.parse(task));
    if (Buffer.byteLength(user) > 12_000) throw new WriterError("invalid");
    let res;
    try {
      res = await this.transport(endpoint, {
        method: "POST", redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(75_000)]),
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + this.key },
        body: JSON.stringify({
          model: modelName, thinking: { type: "disabled" }, max_tokens: 1800,
          response_format: { type: "json_object" }, stream: false,
          messages: [{ role: "system", content: instructions }, { role: "user", content: user }],
        }),
      });
    } catch { throw new WriterError("unavailable"); }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      if (res.status === 401 || res.status === 403) throw new WriterError("unauthorized");
      if (res.status === 429 || res.status === 402) throw new WriterError("rate_limited");
      throw new WriterError("unavailable");
    }
    try {
      const row = await readBounded(res);
      if (row.choices?.[0]?.finish_reason !== "stop") throw new WriterError("invalid");
      return receiptSchema.parse({ model: row.model, promptTokens: row.usage?.prompt_tokens,
        completionTokens: row.usage?.completion_tokens, raw: row.choices[0].message?.content });
    } catch { throw new WriterError("invalid"); }
  }
}
