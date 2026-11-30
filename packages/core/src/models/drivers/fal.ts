import { env } from "../../env";
import { aspectSize } from "../../images/process";
import {
  estimateCost,
  type GenerateRequest,
  type GenerateResult,
  type ImageModelDriver,
  type ModelSpec,
  ProviderBlockedError,
} from "../types";
import { fetchImage, getJson, ProviderHttpError, postJson, sleep, toDataUri } from "./http";

type QueueSubmit = { request_id: string; status_url: string; response_url: string; cancel_url?: string };
type QueueStatus = { status: "IN_QUEUE" | "IN_PROGRESS" | "COMPLETED"; error?: string; error_type?: string };
type FalImages = { images?: { url: string; content_type?: string }[]; has_nsfw_concepts?: boolean[] };

/**
 * Headers for every fal request carrying users' photos:
 * - X-Fal-Store-IO 0: fal otherwise keeps request and response payloads for 90 days.
 * - Object lifecycle: any file fal does store expires after an hour instead of staying public.
 * - Disable fallback: fal may otherwise reroute to a different model, which would make the
 *   catalog's model label (and the Content Credentials) wrong. The app has its own FALLBACK_MODEL.
 */
export function falHeaders(key: string): Record<string, string> {
  return {
    authorization: `Key ${key}`,
    "x-fal-store-io": "0",
    "x-fal-object-lifecycle-preference": JSON.stringify({ expiration_duration_seconds: 3600 }),
    "x-app-fal-disable-fallback": "true",
  };
}

/** fal reports refusals on the result URL as a 422 with typed details. */
const BLOCK_TYPES = new Set(["content_policy_violation", "no_media_generated"]);

export function falBlockReason(err: unknown): string | undefined {
  if (!(err instanceof ProviderHttpError) || err.status !== 422) return undefined;
  try {
    const body = JSON.parse(err.body) as { detail?: { type?: string; msg?: string }[] | string };
    const details = Array.isArray(body.detail) ? body.detail : [];
    const hit = details.find((d) => d.type && BLOCK_TYPES.has(d.type));
    return hit ? `${hit.type}: ${hit.msg ?? ""}`.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** Scale a size into the provider's limits, keeping its aspect, then round each side to the provider's multiple. */
export function fitSize(
  width: number,
  height: number,
  limits: NonNullable<ModelSpec["sizeLimits"]> = {},
): { width: number; height: number } {
  let scale = 1;
  const px = width * height;
  if (limits.minPixels && px < limits.minPixels) scale = Math.sqrt(limits.minPixels / px);
  if (limits.maxPixels && px * scale * scale > limits.maxPixels) scale = Math.sqrt(limits.maxPixels / px);
  if (limits.minSide && Math.min(width, height) * scale < limits.minSide) scale = limits.minSide / Math.min(width, height);
  if (limits.maxSide && Math.max(width, height) * scale > limits.maxSide) scale = limits.maxSide / Math.max(width, height);
  // No rounding unless the provider asks for it: the canvas size is what Keep me exact pastes back onto.
  const m = limits.multipleOf ?? 1;
  // Round up when growing toward a minimum, down when shrinking under a maximum.
  const round = (n: number) => (scale > 1 ? Math.ceil(n / m) : scale < 1 ? Math.floor(n / m) : Math.round(n / m)) * m;
  return { width: Math.max(m, round(width * scale)), height: Math.max(m, round(height * scale)) };
}

/** Size fields differ by endpoint; the catalog's sizeStyle picks the right ones. */
export function falSizeParams(spec: ModelSpec, req: GenerateRequest): Record<string, unknown> {
  switch (spec.sizeStyle ?? "resolution_aspect") {
    case "resolution_aspect":
      return {
        resolution: spec.resolutionValues?.[req.size.resolution] ?? req.size.resolution,
        aspect_ratio: spec.aspectFallback?.[req.size.aspect] ?? req.size.aspect,
      };
    case "image_size_wh": {
      const { width, height } = aspectSize(req.size.aspect, req.size.resolution);
      return { image_size: fitSize(width, height, spec.sizeLimits) };
    }
    case "none":
      return {};
  }
}

export function falBody(spec: ModelSpec, req: GenerateRequest): Record<string, unknown> {
  const images = [...(req.base ? [req.base] : []), ...req.references].slice(0, spec.maxInputImages);
  const omit = new Set(spec.omitFields ?? []);
  return {
    prompt: req.prompt,
    image_urls: images.map((i) => toDataUri(i.data, i.mimeType)),
    ...(omit.has("num_images") ? {} : { num_images: req.count }),
    ...(req.seed !== undefined && !omit.has("seed") ? { seed: req.seed } : {}),
    ...(omit.has("output_format") ? {} : { output_format: "png" }),
    // Results come back inline as data URIs rather than as public CDN files.
    sync_mode: true,
    ...falSizeParams(spec, req),
    ...spec.extraBody,
  };
}

/**
 * fal.ai queue API: submit, poll the status URL it returns, then fetch the
 * result URL it returns (building those URLs from the endpoint id returns 405).
 * An aborted call (batch deadline, lost lease) cancels the job, so a request
 * still waiting in fal's queue is never run or billed.
 */
export class FalDriver implements ImageModelDriver {
  readonly name = "fal" as const;

  async generate(spec: ModelSpec, req: GenerateRequest): Promise<GenerateResult> {
    const key = env().FAL_KEY;
    if (!key) throw new Error("FAL_KEY is not set");
    const headers = falHeaders(key);
    const submit = await postJson<QueueSubmit>(
      "fal",
      `https://queue.fal.run/${spec.providerModel}`,
      falBody(spec, req),
      headers,
      req.signal,
    );
    const cancel = () => {
      if (submit.cancel_url) void fetch(submit.cancel_url, { method: "PUT", headers }).catch(() => {});
    };
    req.signal?.addEventListener("abort", cancel, { once: true });
    if (req.signal?.aborted) cancel();
    try {
      for (let attempt = 0; ; attempt++) {
        req.signal?.throwIfAborted();
        const status = await getJson<QueueStatus>("fal", submit.status_url, headers, req.signal);
        if (status.status === "COMPLETED") {
          if (status.error && /content|safety|nsfw|policy|moderat/i.test(`${status.error_type} ${status.error}`))
            throw new ProviderBlockedError("fal", status.error);
          break;
        }
        await sleep(Math.min(2000, 400 + attempt * 200), req.signal);
      }
      let result: FalImages;
      try {
        result = await getJson<FalImages>("fal", submit.response_url, headers, req.signal);
      } catch (err) {
        // A refusal arrives here as a 422; it must not be retried on the fallback model.
        const blocked = falBlockReason(err);
        if (blocked) throw new ProviderBlockedError("fal", blocked);
        throw err;
      }
      const out = [];
      for (const [i, img] of (result.images ?? []).entries()) {
        if (result.has_nsfw_concepts?.[i]) continue;
        out.push(await fetchImage("fal", img.url, req.signal));
      }
      if (!out.length) throw new ProviderBlockedError("fal", "fal returned no usable images (safety checker or empty result)");
      return { images: out, costUsd: estimateCost(spec, { ...req, count: out.length }), providerRequestId: submit.request_id };
    } finally {
      req.signal?.removeEventListener("abort", cancel);
    }
  }
}
