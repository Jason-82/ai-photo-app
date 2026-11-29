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
import { fetchImage, getJson, postJson, sleep, toDataUri } from "./http";

type QueueSubmit = { request_id: string; status_url: string; response_url: string };
type QueueStatus = { status: "IN_QUEUE" | "IN_PROGRESS" | "COMPLETED"; error?: string; error_type?: string };
type FalImages = { images?: { url: string; content_type?: string }[]; has_nsfw_concepts?: boolean[] };

/** Size fields differ by endpoint; the catalog's sizeStyle picks the right ones. */
export function falSizeParams(spec: ModelSpec, req: GenerateRequest): Record<string, unknown> {
  switch (spec.sizeStyle ?? "resolution_aspect") {
    case "resolution_aspect":
      return { resolution: req.size.resolution, aspect_ratio: req.size.aspect };
    case "image_size_wh": {
      const { width, height } = aspectSize(req.size.aspect, req.size.resolution);
      return { image_size: { width, height } };
    }
    case "none":
      return {};
  }
}

/**
 * fal.ai queue API: submit, poll the status URL it returns, then fetch the
 * result URL it returns (building those URLs from the endpoint id returns 405).
 * One key reaches most candidate models, which suits the bake-off.
 */
export class FalDriver implements ImageModelDriver {
  readonly name = "fal" as const;

  async generate(spec: ModelSpec, req: GenerateRequest): Promise<GenerateResult> {
    const key = env().FAL_KEY;
    if (!key) throw new Error("FAL_KEY is not set");
    const headers = { authorization: `Key ${key}` };
    const images = [...(req.base ? [req.base] : []), ...req.references].slice(0, spec.maxInputImages);
    const body = {
      prompt: req.prompt,
      image_urls: images.map((i) => toDataUri(i.data, i.mimeType)),
      num_images: req.count,
      ...(req.seed !== undefined ? { seed: req.seed } : {}),
      output_format: "png",
      ...falSizeParams(spec, req),
      ...spec.extraBody,
    };
    const submit = await postJson<QueueSubmit>("fal", `https://queue.fal.run/${spec.providerModel}`, body, headers, req.signal);
    for (let attempt = 0; ; attempt++) {
      const status = await getJson<QueueStatus>("fal", submit.status_url, headers, req.signal);
      if (status.status === "COMPLETED") {
        if (status.error) {
          if (/content|safety|nsfw|policy/i.test(`${status.error_type} ${status.error}`))
            throw new ProviderBlockedError("fal", status.error);
          throw new Error(`fal error: ${status.error}`);
        }
        break;
      }
      await sleep(Math.min(2000, 400 + attempt * 200), req.signal);
    }
    const result = await getJson<FalImages>("fal", submit.response_url, headers, req.signal);
    const out = [];
    for (const [i, img] of (result.images ?? []).entries()) {
      if (result.has_nsfw_concepts?.[i]) continue;
      out.push(await fetchImage("fal", img.url, req.signal));
    }
    if (!out.length) throw new ProviderBlockedError("fal", "fal returned no usable images (safety checker or empty result)");
    return { images: out, costUsd: estimateCost(spec, { ...req, count: out.length }), providerRequestId: submit.request_id };
  }
}
