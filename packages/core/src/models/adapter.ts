import type { ModelCallOperation } from "../db/schema";
import { env } from "../env";
import { BlockedError, type CallContext, tracked } from "../telemetry";
import { fallbackModel } from "./catalog";
import { BytePlusDriver } from "./drivers/byteplus";
import { FalDriver } from "./drivers/fal";
import { GeminiDriver } from "./drivers/gemini";
import { ProviderHttpError, sleep } from "./drivers/http";
import { MockDriver } from "./drivers/mock";
import { OpenAIDriver } from "./drivers/openai";
import { OpenRouterDriver } from "./drivers/openrouter";
import { XaiDriver } from "./drivers/xai";
import { fitInputs } from "./inputs";
import {
  type DriverName,
  type GenerateRequest,
  type GenerateResult,
  type ImageModelDriver,
  type ModelSpec,
  ProviderBlockedError,
} from "./types";

const drivers: Record<DriverName, ImageModelDriver> = {
  mock: new MockDriver(),
  fal: new FalDriver(),
  openrouter: new OpenRouterDriver(),
  gemini: new GeminiDriver(),
  openai: new OpenAIDriver(),
  byteplus: new BytePlusDriver(),
  xai: new XaiDriver(),
};

export function setDriverForTests(name: DriverName, driver: ImageModelDriver): void {
  drivers[name] = driver;
}

/** A small per-provider semaphore so a burst of candidates doesn't trip rate limits. */
class Semaphore {
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  constructor(private readonly limit: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) await new Promise<void>((r) => this.waiting.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }
}
const semaphores = new Map<string, Semaphore>();
function semaphoreFor(driver: string): Semaphore {
  let s = semaphores.get(driver);
  if (!s) {
    s = new Semaphore(Math.max(1, env().MODEL_CONCURRENCY));
    semaphores.set(driver, s);
  }
  return s;
}

function operationFor(mode: GenerateRequest["mode"]): ModelCallOperation {
  return mode === "harmonize" ? "harmonize" : mode === "refine" ? "refine" : "generate";
}

function isRetryable(err: unknown): boolean {
  if (err instanceof ProviderBlockedError) return false;
  if (err instanceof ProviderHttpError) return err.retryable;
  return err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError" || err.name === "TypeError");
}

async function callOnce(spec: ModelSpec, req: GenerateRequest, ctx: CallContext | undefined): Promise<GenerateResult> {
  const driver = drivers[spec.driver];
  const timeout = AbortSignal.timeout(env().MODEL_CALL_TIMEOUT_MS);
  const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
  return semaphoreFor(spec.driver).run(() =>
    tracked(
      ctx,
      {
        provider: spec.driver,
        model: spec.key,
        operation: operationFor(req.mode),
        meta: {
          mode: req.mode,
          count: req.count,
          seed: req.seed,
          aspect: req.size.aspect,
          resolution: req.size.resolution,
          inputs: req.references.length + (req.base ? 1 : 0),
        },
      },
      async () => {
        try {
          return await driver.generate(spec, { ...req, signal });
        } catch (err) {
          // Surface provider safety blocks as "blocked" in model_calls.
          if (err instanceof ProviderBlockedError) throw Object.assign(new BlockedError(err.message), { cause: err });
          throw err;
        }
      },
      (r) => r.costUsd,
    ),
  );
}

/**
 * The single entry point for image generation. Splits `count` into calls the
 * provider can serve, retries once on transient errors, and falls back to
 * FALLBACK_MODEL if the primary is down. Every call lands in model_calls with
 * its cost and latency.
 */
export async function generateImages(
  spec: ModelSpec,
  req: GenerateRequest,
  ctx?: CallContext,
): Promise<GenerateResult & { modelKey: string }> {
  const calls: number[] = [];
  for (let left = req.count; left > 0; left -= spec.maxPerCall) calls.push(Math.min(left, spec.maxPerCall));

  const run = async (model: ModelSpec): Promise<GenerateResult> => {
    // Per model: its own image limit, total-pixel cap and size-based pricing (the fallback may differ).
    const fitted = await fitInputs(model, req);
    const parts = await Promise.all(
      calls.map(async (n, i) => {
        const sub = { ...fitted, count: n, seed: req.seed !== undefined ? req.seed + i * 1009 : undefined };
        try {
          return await callOnce(model, sub, ctx);
        } catch (err) {
          if (!isRetryable(err) || req.signal?.aborted) throw err;
          await sleep(800 + Math.random() * 700, req.signal);
          return callOnce(model, sub, ctx);
        }
      }),
    );
    return {
      images: parts.flatMap((p) => p.images),
      costUsd: parts.reduce((s, p) => s + p.costUsd, 0),
      providerRequestId: parts[0]?.providerRequestId,
    };
  };

  try {
    return { ...(await run(spec)), modelKey: spec.key };
  } catch (err) {
    const fb = fallbackModel();
    const blocked = err instanceof Error && (err.name === "BlockedError" || err instanceof ProviderBlockedError);
    if (!fb || fb.key === spec.key || blocked || req.signal?.aborted) throw err;
    console.warn(`[models] ${spec.key} failed (${(err as Error).message}); falling back to ${fb.key}`);
    return { ...(await run(fb)), modelKey: fb.key };
  }
}

export function isBlockedError(err: unknown): boolean {
  return err instanceof Error && (err.name === "BlockedError" || err instanceof ProviderBlockedError);
}
