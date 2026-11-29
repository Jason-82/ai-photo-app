import { env } from "../../env";
import {
  estimateCost,
  type GenerateRequest,
  type GenerateResult,
  type ImageModelDriver,
  type ModelSpec,
  ProviderBlockedError,
} from "../types";
import { fetchImage, postJson, toDataUri } from "./http";

type XaiResponse = { data?: { url?: string; b64_json?: string }[] };

/** xAI has no 4:5; the pipeline crops to the exact aspect afterwards. */
const ASPECT: Record<string, string> = { "4:5": "3:4", "9:16": "9:16", "1:1": "1:1", "3:2": "3:2" };

/** Grok Imagine image edits: up to 5 input images, referred to as <IMAGE_0>... in the prompt. */
export class XaiDriver implements ImageModelDriver {
  readonly name = "xai" as const;

  async generate(spec: ModelSpec, req: GenerateRequest): Promise<GenerateResult> {
    const key = env().XAI_API_KEY;
    if (!key) throw new Error("XAI_API_KEY is not set");
    const images = [...(req.base ? [req.base] : []), ...req.references].slice(0, spec.maxInputImages);
    const tags = images.map((_, i) => `<IMAGE_${i}>`).join(", ");
    const res = await postJson<XaiResponse>(
      "xai",
      "https://api.x.ai/v1/images/edits",
      {
        model: spec.providerModel,
        prompt: images.length ? `Input images: ${tags}.\n${req.prompt}` : req.prompt,
        images: images.map((i) => ({ url: toDataUri(i.data, i.mimeType) })),
        aspect_ratio: ASPECT[req.size.aspect] ?? "auto",
        resolution: req.size.resolution === "1K" ? "1k" : "2k",
        n: req.count,
        response_format: "b64_json",
        ...spec.extraBody,
      },
      { authorization: `Bearer ${key}` },
      req.signal,
    );
    const out = await Promise.all(
      (res.data ?? []).map(async (d) =>
        d.b64_json
          ? { data: Buffer.from(d.b64_json, "base64"), mimeType: "image/jpeg" }
          : d.url
            ? fetchImage("xai", d.url, req.signal)
            : null,
      ),
    );
    const imgs = out.filter((x): x is { data: Buffer; mimeType: string } => Boolean(x));
    if (!imgs.length) throw new ProviderBlockedError("xai", "Grok Imagine returned no image");
    // The docs return usage.cost_in_usd_ticks without stating the unit, so the catalog estimate is logged instead.
    return { images: imgs, costUsd: estimateCost(spec, { ...req, count: imgs.length }) };
  }
}
