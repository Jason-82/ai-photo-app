import sharp from "sharp";
import { env } from "../../env";
import { maskBytes } from "../../images/compose";
import { aspectSize } from "../../images/process";
import {
  estimateCost,
  type GenerateRequest,
  type GenerateResult,
  type ImageModelDriver,
  type ModelSpec,
  ProviderBlockedError,
} from "../types";
import { ProviderHttpError } from "./http";

type ImagesResponse = {
  data?: { b64_json?: string }[];
  usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { text_tokens?: number; image_tokens?: number } };
};

/** USD per token for GPT Image 2.6 (image in, image out, text in). */
const PRICE = { imageIn: 8 / 1e6, imageOut: 30 / 1e6, textIn: 5 / 1e6 };

/**
 * GPT Image 2.6 takes custom sizes: multiples of 16, long edge at most 3840,
 * 655,360 to 8,294,400 pixels. Ask for the exact aspect so nothing is cropped.
 */
export function openaiSize(req: GenerateRequest): string {
  let { width, height } = aspectSize(req.size.aspect, req.size.resolution);
  const scaleDown = Math.min(1, 3840 / Math.max(width, height), Math.sqrt(8_294_400 / (width * height)));
  const scaleUp = Math.max(1, Math.sqrt(655_360 / (width * height)));
  width *= scaleDown * scaleUp;
  height *= scaleDown * scaleUp;
  // Round toward the limit we were scaled away from, so rounding can't push us back past it.
  const step = scaleUp > 1 ? Math.ceil : scaleDown < 1 ? Math.floor : Math.round;
  const r16 = (n: number) => Math.max(16, step(n / 16) * 16);
  return `${r16(width)}x${r16(height)}`;
}

/** OpenAI Images API edits endpoint (multipart): several input images and an optional mask. */
export class OpenAIDriver implements ImageModelDriver {
  readonly name = "openai" as const;

  async generate(spec: ModelSpec, req: GenerateRequest): Promise<GenerateResult> {
    const key = env().OPENAI_API_KEY;
    if (!key) throw new Error("OPENAI_API_KEY is not set");
    const form = new FormData();
    form.set("model", spec.providerModel);
    form.set("prompt", req.prompt);
    form.set("n", String(req.count));
    form.set("size", openaiSize(req));
    form.set("output_format", "png");
    for (const [k, v] of Object.entries(spec.extraBody ?? {})) form.set(k, String(v));
    const images = [...(req.base ? [req.base] : []), ...req.references].slice(0, spec.maxInputImages);
    for (const [i, img] of images.entries()) {
      form.append(
        "image[]",
        new Blob([new Uint8Array(img.data)], { type: img.mimeType }),
        `input-${i}.${img.mimeType === "image/png" ? "png" : "jpg"}`,
      );
    }
    if (req.mask && req.base && spec.supportsMask) {
      // The mask must match the base image's format and size and have alpha: transparent = may edit.
      const { width = 1024, height = 1024 } = await sharp(req.base.data).metadata();
      const editable = await maskBytes(req.mask, width, height);
      const rgba = Buffer.alloc(width * height * 4);
      for (let i = 0; i < width * height; i++) rgba[i * 4 + 3] = 255 - (editable[i] ?? 255);
      const png = await sharp(rgba, { raw: { width, height, channels: 4 } })
        .png()
        .toBuffer();
      form.set("mask", new Blob([new Uint8Array(png)], { type: "image/png" }), "mask.png");
    }
    const res = await fetch("https://api.openai.com/v1/images/edits", {
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
      body: form,
      signal: req.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      if (res.status === 400 && /moderation|safety|content_policy/i.test(text))
        throw new ProviderBlockedError("openai", text.slice(0, 300));
      throw new ProviderHttpError("openai", res.status, text);
    }
    const json = JSON.parse(text) as ImagesResponse;
    const out = (json.data ?? []).flatMap((d) => (d.b64_json ? [{ data: Buffer.from(d.b64_json, "base64"), mimeType: "image/png" }] : []));
    if (!out.length) throw new ProviderBlockedError("openai", "OpenAI returned no image");
    const u = json.usage;
    const cost = u?.output_tokens
      ? (u.input_tokens_details?.image_tokens ?? 0) * PRICE.imageIn +
        (u.input_tokens_details?.text_tokens ?? 0) * PRICE.textIn +
        u.output_tokens * PRICE.imageOut
      : estimateCost(spec, { ...req, count: out.length });
    return { images: out, costUsd: cost };
  }
}
