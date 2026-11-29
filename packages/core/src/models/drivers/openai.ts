import sharp from "sharp";
import { env } from "../../env";
import { aspectRatio } from "../../images/process";
import { estimateCost, type GenerateRequest, type GenerateResult, type ImageModelDriver, type ModelSpec, ProviderBlockedError } from "../types";
import { ProviderHttpError } from "./http";

type ImagesResponse = {
  data?: { b64_json?: string }[];
  error?: { code?: string; message?: string };
};

/** The closest OpenAI size; the pipeline cover-crops to the exact aspect afterwards. */
function sizeFor(aspect: GenerateRequest["size"]["aspect"]): string {
  const r = aspectRatio(aspect);
  if (r > 1.2) return "1536x1024";
  if (r < 0.85) return "1024x1536";
  return "1024x1024";
}

/** OpenAI Images API edits endpoint (multipart), which takes several input images and an optional mask. */
export class OpenAIDriver implements ImageModelDriver {
  readonly name = "openai" as const;

  async generate(spec: ModelSpec, req: GenerateRequest): Promise<GenerateResult> {
    const key = env().OPENAI_API_KEY;
    if (!key) throw new Error("OPENAI_API_KEY is not set");
    const form = new FormData();
    form.set("model", spec.providerModel);
    form.set("prompt", req.prompt);
    form.set("n", String(req.count));
    form.set("size", sizeFor(req.size.aspect));
    form.set("output_format", "png");
    for (const [k, v] of Object.entries(spec.extraBody ?? {})) form.set(k, String(v));
    const images = [...(req.base ? [req.base] : []), ...req.references].slice(0, spec.maxInputImages);
    for (const [i, img] of images.entries()) {
      form.append("image[]", new Blob([new Uint8Array(img.data)], { type: img.mimeType }), `input-${i}.${img.mimeType === "image/png" ? "png" : "jpg"}`);
    }
    if (req.mask && req.base && spec.supportsMask) {
      // OpenAI masks are RGBA: fully transparent where the model may edit.
      const { width = 1024, height = 1024 } = await sharp(req.base.data).metadata();
      const keep = await sharp(req.mask).resize(width, height).grayscale().negate().raw().toBuffer();
      const rgba = await sharp({ create: { width, height, channels: 3, background: "#000000" } })
        .joinChannel(keep, { raw: { width, height, channels: 1 } })
        .png()
        .toBuffer();
      form.set("mask", new Blob([new Uint8Array(rgba)], { type: "image/png" }), "mask.png");
    }
    const res = await fetch("https://api.openai.com/v1/images/edits", {
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
      body: form,
      signal: req.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      if (res.status === 400 && /moderation|safety|content_policy/i.test(text)) throw new ProviderBlockedError("openai", text.slice(0, 300));
      throw new ProviderHttpError("openai", res.status, text);
    }
    const json = JSON.parse(text) as ImagesResponse;
    const out = (json.data ?? []).flatMap((d) => (d.b64_json ? [{ data: Buffer.from(d.b64_json, "base64"), mimeType: "image/png" }] : []));
    if (!out.length) throw new ProviderBlockedError("openai", "OpenAI returned no image");
    return { images: out, costUsd: estimateCost(spec, { ...req, count: out.length }) };
  }
}
