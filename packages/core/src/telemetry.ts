import { getDb } from "./db/client";
import { type ModelCallOperation, modelCalls } from "./db/schema";

export type CallContext = { requestId?: string; candidateId?: string; uploadId?: string };

export type CallRecord = {
  provider: string;
  model: string;
  operation: ModelCallOperation;
  status: "ok" | "error" | "timeout" | "blocked";
  latencyMs: number;
  costUsd?: number;
  error?: string;
  meta?: Record<string, unknown>;
};

/** Persist one outside call (model, check or LLM). Logging must never break the pipeline. */
export async function recordCall(ctx: CallContext | undefined, rec: CallRecord): Promise<void> {
  try {
    await getDb()
      .insert(modelCalls)
      .values({
        requestId: ctx?.requestId,
        candidateId: ctx?.candidateId,
        uploadId: ctx?.uploadId,
        provider: rec.provider,
        model: rec.model,
        operation: rec.operation,
        status: rec.status,
        latencyMs: Math.round(rec.latencyMs),
        costUsd: (rec.costUsd ?? 0).toFixed(5),
        error: rec.error?.slice(0, 2000),
        meta: rec.meta,
      });
  } catch (err) {
    console.error("[telemetry] failed to record call", err);
  }
}

export class BlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BlockedError";
  }
}

function isTimeout(err: unknown): boolean {
  return err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError" || /timed? ?out/i.test(err.message));
}

/**
 * Time an outside call and record it. `cost` lets the caller compute the
 * actual cost from the result (token usage, images returned, ...).
 */
export async function tracked<T>(
  ctx: CallContext | undefined,
  info: { provider: string; model: string; operation: ModelCallOperation; meta?: Record<string, unknown> },
  fn: () => Promise<T>,
  cost?: (result: T) => number,
): Promise<T> {
  const start = performance.now();
  try {
    const result = await fn();
    await recordCall(ctx, {
      ...info,
      status: "ok",
      latencyMs: performance.now() - start,
      costUsd: cost ? cost(result) : 0,
    });
    return result;
  } catch (err) {
    await recordCall(ctx, {
      ...info,
      status: err instanceof BlockedError ? "blocked" : isTimeout(err) ? "timeout" : "error",
      latencyMs: performance.now() - start,
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}
