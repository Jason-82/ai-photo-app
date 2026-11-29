import { env } from "../../env";
import { aspectSize } from "../../images/process";
import { estimateCost, type GenerateRequest, type GenerateResult, type ImageModelDriver, type ModelSpec, ProviderBlockedError } from "../types";
import { fetchImage, getJson, postJson, sleep, toDataUri } from "./http";

type QueueSubmit = { request_id: string; status_url: string; response_url: string };
type QueueStatus = { status: "IN_QUEUE" | "IN_PROGRESS" | "COMPLETED"; error?: string };
type FalImages = { images?: { url: string; content_type?: string }[]; has_nsfw_concepts?: boolean[] };

/**
 * fal.ai queue API: submit, poll status, fetch result. Good for the bake-off,
 * since one key reaches many models. Input fields differ slightly between
 * endpoints; `extraBody` in the catalog adjusts them per model.
 */
export class FalDriver implements ImageModelDriver {
  readonly name = "fal" as const;

  async generate(spec: ModelSpec, req: GenerateRequest): Promise<GenerateResult> {
    const key = env().FAL_KEY;
    if (!key) throw new Error("FAL_KEY is not set");
    const headers = { authorization: `Key ${key}` };
    const images = [...(req.base ? [req.base] : []), ...req.references].slice(0, spec.maxInputImages);
    const { width, height } = aspectSize(req.size.aspect, req.size.resolution);
    const body = {
      prompt: req.prompt,
      image_urls: images.map((i) => toDataUri(i.data, i.mimeType)),
      num_images: req.count,
      seed: req.seed,
      output_format: "png",
      aspect_ratio: req.size.aspect,
      image_size: { width, height },
      resolution: req.size.resolution,
      enable_safety_checker: true,
      ...spec.extraBody,
    };
    const submit = await postJson<QueueSubmit>("fal", `https://queue.fal.run/${spec.providerModel}`, body, headers, req.signal);
    for (let attempt = 0; ; attempt++) {
      const status = await getJson<QueueStatus>("fal", submit.status_url, headers, req.signal);
      if (status.status === "COMPLETED") break;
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
