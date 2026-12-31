import { createHash, randomUUID, timingSafeEqual } from "node:crypto";

import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { z } from "zod";
import { ReadRequestSchema } from "@attention/content-reader-contracts";

import { FetcherError } from "./errors.js";
import { safeFetch } from "./safe-fetch.js";
import { readDocument, type BrowserReader } from "./read-document.js";
import { withBrowserAdmission, type BrowserAdmission } from "./browser-reader.js";
import {readerStartupOptions} from "./admission-coordinator.js";
import type { EvidenceWindows } from "@attention/content-reader";
import { ReaderLearning } from "./hl/engine.js";
import { History } from "./hl/store.js";

const DEFAULT_MAX_CONCURRENCY = 16;
const DEFAULT_MAX_QUEUE = 32;
const DEFAULT_QUEUE_TIMEOUT_MS = 1_000;
const MAX_REQUEST_BODY_BYTES = 16 * 1024;

const envSchema = z.object({
  FETCHER_HOST: z.string().default("127.0.0.1"),
  FETCHER_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(128)
    .default(DEFAULT_MAX_CONCURRENCY),
  FETCHER_MAX_QUEUE: z.coerce.number().int().min(0).max(512).default(DEFAULT_MAX_QUEUE),
  FETCHER_PORT: z.coerce.number().int().min(1).max(65_535).default(4100),
  FETCHER_QUEUE_TIMEOUT_MS: z.coerce.number().int().min(50).max(8_000)
    .default(DEFAULT_QUEUE_TIMEOUT_MS),
  FETCHER_SHARED_SECRET: z.string().min(32),
  ATTENTION_HL_MODE: z.enum(["off", "shadow", "auto"]).default("off")
});

const requestSchema = z.object({
  mode: z.enum(["resolve", "metadata"]).default("resolve"),
  sourceKind: z
    .enum(["douyin", "xiaohongshu", "wechat_official_article", "generic_web"])
    .default("generic_web"),
  url: z.string().min(1).max(4_096)
});

function isAuthorized(header: string | undefined, expected: string): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  const actual = Buffer.from(header.slice("Bearer ".length));
  const target = Buffer.from(expected);
  return actual.length === target.length && timingSafeEqual(actual, target);
}

class RequestBodyTooLargeError extends Error {}

function safeTargetLogFields(rawUrl: string): {
  host: string | null;
  pathFingerprint: string | null;
} {
  try {
    const url = new URL(rawUrl);
    return {
      host: url.hostname.toLowerCase().replace(/\.+$/u, ""),
      pathFingerprint: createHash("sha256")
        .update(url.pathname)
        .digest("hex")
        .slice(0, 16),
    };
  } catch {
    return { host: null, pathFingerprint: null };
  }
}

async function cancelBody(body: ReadableStream<Uint8Array> | null): Promise<void> {
  await body?.cancel().catch(() => undefined);
}

async function readLimitedJson(request: Request, signal?: AbortSignal): Promise<unknown> {
  const declaredLength = request.headers.get("content-length");
  if (declaredLength && /^\d+$/u.test(declaredLength) &&
    Number(declaredLength) > MAX_REQUEST_BODY_BYTES) {
    await cancelBody(request.body);
    throw new RequestBodyTooLargeError();
  }
  if (!request.body) return undefined;

  const reader = request.body.getReader();
  const abort = (): void => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener("abort", abort, {once: true});
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    signal?.throwIfAborted();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      received += value.byteLength;
      if (received > MAX_REQUEST_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new RequestBodyTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    signal?.removeEventListener("abort", abort);
    reader.releaseLock();
  }
  signal?.throwIfAborted();

  const body = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)) as unknown;
}

type ReleaseCapacity = () => void;

interface CapacityWaiter {
  abort: (() => void) | null;
  resolve: (release: ReleaseCapacity | null) => void;
  signal: AbortSignal | null;
  timeout: ReturnType<typeof setTimeout>;
}

class CapacityLimiter {
  private active = 0;
  private readonly queue: CapacityWaiter[] = [];

  constructor(
    private readonly maxConcurrency: number,
    private readonly maxQueue: number,
    private readonly queueTimeoutMs: number,
  ) {}

  async acquire(signal?: AbortSignal): Promise<ReleaseCapacity | null> {
    if (signal?.aborted) return null;
    if (this.active < this.maxConcurrency) {
      this.active += 1;
      return this.releaseHandle();
    }
    if (this.queue.length >= this.maxQueue) return null;

    return await new Promise<ReleaseCapacity | null>((resolve) => {
      const waiter: CapacityWaiter = {
        abort: null,
        resolve,
        signal: signal ?? null,
        timeout: setTimeout(() => this.rejectWaiter(waiter), this.queueTimeoutMs),
      };
      if (signal) {
        waiter.abort = (): void => this.rejectWaiter(waiter);
        signal.addEventListener("abort", waiter.abort, { once: true });
      }
      this.queue.push(waiter);
    });
  }

  private cleanupWaiter(waiter: CapacityWaiter): void {
    clearTimeout(waiter.timeout);
    if (waiter.signal && waiter.abort) {
      waiter.signal.removeEventListener("abort", waiter.abort);
    }
  }

  private dispatchNext(): void {
    while (this.active < this.maxConcurrency) {
      const waiter = this.queue.shift();
      if (!waiter) return;
      this.cleanupWaiter(waiter);
      if (waiter.signal?.aborted) {
        waiter.resolve(null);
        continue;
      }
      this.active += 1;
      waiter.resolve(this.releaseHandle());
    }
  }

  private rejectWaiter(waiter: CapacityWaiter): void {
    const index = this.queue.indexOf(waiter);
    if (index < 0) return;
    this.queue.splice(index, 1);
    this.cleanupWaiter(waiter);
    waiter.resolve(null);
  }

  private releaseHandle(): ReleaseCapacity {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active -= 1;
      this.dispatchNext();
    };
  }
}

export interface FetcherAppOptions {
  learning?: ReaderLearning;
  fetchOperation?: typeof safeFetch;
  browser?: BrowserReader | null;
  browserAdmission?: BrowserAdmission | null;
  maxConcurrency?: number;
  maxQueue?: number;
  queueTimeoutMs?: number;
}

export function createApp(sharedSecret: string, options: FetcherAppOptions = {}): Hono {
  const app = new Hono();
  const capacity = new CapacityLimiter(
    options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY,
    options.maxQueue ?? DEFAULT_MAX_QUEUE,
    options.queueTimeoutMs ?? DEFAULT_QUEUE_TIMEOUT_MS,
  );
  const fetchOperation = options.fetchOperation ?? safeFetch;

  app.get("/health", (context) => context.json({ status: "ok" }));
  app.get("/v1/hl/status", context => {
    context.header("Cache-Control", "no-store");
    if (!isAuthorized(context.req.header("authorization"), sharedSecret)) {
      return context.json({ error: { code: "unauthorized" } }, 401);
    }
    try {
      return context.json(options.learning?.status() ?? { mode: "off" });
    } catch {
      return context.json({ error: { code: "hl_unavailable" } }, 503);
    }
  });

  app.post("/v1/read", async (context) => {
    context.header("Cache-Control", "no-store");
    if (!isAuthorized(context.req.header("authorization"), sharedSecret)) {
      await cancelBody(context.req.raw.body);
      return context.json({error: {code: "unauthorized"}}, 401);
    }
    const deadline = new AbortController();
    const signal = AbortSignal.any([context.req.raw.signal, deadline.signal]);
    const timer = setTimeout(() => deadline.abort(), 90_000);
    const release = await capacity.acquire(signal);
    if (!release) {
      clearTimeout(timer);
      await cancelBody(context.req.raw.body);
      context.header("Retry-After", "1");
      return context.json({error: {code: "overloaded"}}, 503);
    }
    try {
      let payload: unknown;
      try { payload = await readLimitedJson(context.req.raw, signal); }
      catch (error) {
        if (signal.aborted) return context.json({error: {code: "timeout"}}, 408);
        return error instanceof RequestBodyTooLargeError
          ? context.json({error: {code: "request_too_large"}}, 413)
          : context.json({error: {code: "invalid_request"}}, 400);
      }
      const parsed = ReadRequestSchema.safeParse(payload);
      if (!parsed.success) return context.json({error: {code: "invalid_request"}}, 400);
      const browser = options.browser ? withBrowserAdmission(options.browser, options.browserAdmission ?? null,
        context.req.header("x-reader-admission"), parsed.data) : null;
      let windows: EvidenceWindows | undefined;
      const result = await readDocument({...parsed.data, signal}, {
        staticRead: fetchOperation, browser, now: Date.now,
        ...(options.learning && { observe: (value: EvidenceWindows) => { windows = value; } }),
      });
      return context.json(options.learning?.apply(parsed.data.sourceKind, result, windows) ?? result);
    } finally { clearTimeout(timer); release(); }
  });

  app.post("/v1/fetch", async (context) => {
    if (!isAuthorized(context.req.header("authorization"), sharedSecret)) {
      await cancelBody(context.req.raw.body);
      return context.json({ error: { code: "unauthorized" } }, 401);
    }

    const release = await capacity.acquire(context.req.raw.signal);
    if (!release) {
      await cancelBody(context.req.raw.body);
      context.header("Cache-Control", "no-store");
      context.header("Retry-After", "1");
      return context.json({ error: { code: "overloaded" } }, 503);
    }

    const requestId = randomUUID();
    context.header("X-Request-Id", requestId);
    let requestForLog: z.infer<typeof requestSchema> | null = null;
    try {
      let payload: unknown;
      try {
        payload = await readLimitedJson(context.req.raw);
      } catch (error) {
        if (error instanceof RequestBodyTooLargeError) {
          context.header("Cache-Control", "no-store");
          return context.json({ error: { code: "request_too_large" } }, 413);
        }
        return context.json({ error: { code: "invalid_request" } }, 400);
      }
      const parsed = requestSchema.safeParse(payload);
      if (!parsed.success) {
        return context.json({ error: { code: "invalid_request" } }, 400);
      }
      requestForLog = parsed.data;

      return context.json(
        await fetchOperation(parsed.data.url, parsed.data.sourceKind, parsed.data.mode)
      );
    } catch (error) {
      if (error instanceof FetcherError) {
        const target = requestForLog
          ? safeTargetLogFields(requestForLog.url)
          : { host: null, pathFingerprint: null };
        console.warn(JSON.stringify({
          code: error.code,
          event: "fetcher.request_rejected",
          host: target.host,
          mode: requestForLog?.mode ?? null,
          path_fingerprint: target.pathFingerprint,
          request_id: requestId,
          source_kind: requestForLog?.sourceKind ?? null,
        }));
        return context.json(
          { error: { code: error.code, request_id: requestId } },
          422,
        );
      }
      console.error(JSON.stringify({
        event: "fetcher.request_failed",
        request_id: requestId,
      }));
      return context.json({ error: { code: "internal_error" } }, 500);
    } finally {
      release();
    }
  });

  return app;
}

if (process.env.NODE_ENV !== "test") {
  const env = envSchema.parse(process.env);
  const mode = env.ATTENTION_HL_MODE;
  const learning = mode === "off" ? undefined :
    new ReaderLearning(new History(process.env.ATTENTION_HL_DB || "/var/lib/attention-hl/reader.db"),
      mode, undefined, undefined, undefined, process.env.ATTENTION_HL_CODING === "deepseek");
  serve({
    fetch: createApp(env.FETCHER_SHARED_SECRET, {
      ...(learning && { learning }),
      ...readerStartupOptions(process.env),
      maxConcurrency: env.FETCHER_MAX_CONCURRENCY,
      maxQueue: env.FETCHER_MAX_QUEUE,
      queueTimeoutMs: env.FETCHER_QUEUE_TIMEOUT_MS,
    }).fetch,
    hostname: env.FETCHER_HOST,
    port: env.FETCHER_PORT
  });
}
