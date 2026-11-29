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

type ArkResponse = { data?: { url?: string; b64_json?: string }[]; error?: { code?: string; message?: string } };

/**
 * Seedream on BytePlus ModelArk (direct; cheaper than through fal). One
 * image per call; `size` is a tier ("1K"/"1.5K"/"2K") with the aspect ratio
 * described in the prompt, or explicit WxH. We send WxH for an exact aspect.
 */
export class BytePlusDriver implements ImageModelDriver {
  readonly name = "byteplus" as const;

  async generate(spec: ModelSpec, req: GenerateRequest): Promise<GenerateResult> {
    const key = env().BYTEPLUS_API_KEY;
    if (!key) throw new Error("BYTEPLUS_API_KEY is not set");
    const images = [...(req.base ? [req.base] : []), ...req.references].slice(0, spec.maxInputImages);
    const [w, h] = req.size.aspect.split(":").map(Number) as [number, number];
    // Keep within 921,600-8,294,400 pixels at the requested tier.
    const targetPixels = req.size.resolution === "1K" ? 1_048_576 : 4_194_304;
    const width = Math.round(Math.sqrt((targetPixels * w) / h) / 16) * 16;
    const height = Math.round(Math.sqrt((targetPixels * h) / w) / 16) * 16;
    const res = await postJson<ArkResponse>(
      "byteplus",
      "https://ark.ap-southeast.bytepluses.com/api/v3/images/generations",
      {
        model: spec.providerModel,
        prompt: req.prompt,
        image: images.map((i) => toDataUri(i.data, i.mimeType)),
        size: `${width}x${height}`,
        response_format: "b64_json",
        ...(req.seed !== undefined ? { seed: req.seed } : {}),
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
            ? fetchImage("byteplus", d.url, req.signal)
            : null,
      ),
    );
    const imgs = out.filter((x): x is { data: Buffer; mimeType: string } => Boolean(x));
    if (!imgs.length) throw new ProviderBlockedError("byteplus", res.error?.message ?? "Seedream returned no image");
    return { images: imgs, costUsd: estimateCost(spec, { ...req, count: imgs.length }) };
  }
}
