import { env } from "../../env";
import {
  estimateCost,
  type GenerateRequest,
  type GenerateResult,
  type ImageModelDriver,
  type ModelSpec,
  ProviderBlockedError,
} from "../types";
import { postJson } from "./http";

type Part = { text?: string; inlineData?: { mimeType: string; data: string }; inline_data?: { mime_type: string; data: string } };
type GeminiResponse = {
  candidates?: { content?: { parts?: Part[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  responseId?: string;
};

const BLOCK_REASONS = new Set([
  "SAFETY",
  "IMAGE_SAFETY",
  "PROHIBITED_CONTENT",
  "IMAGE_PROHIBITED_CONTENT",
  "BLOCKLIST",
  "SPII",
  "RECITATION",
]);

/** Google Gemini API (Nano Banana family): generateContent with image output. */
export class GeminiDriver implements ImageModelDriver {
  readonly name = "gemini" as const;

  async generate(spec: ModelSpec, req: GenerateRequest): Promise<GenerateResult> {
    const key = env().GEMINI_API_KEY;
    if (!key) throw new Error("GEMINI_API_KEY is not set");
    const images = [...(req.base ? [req.base] : []), ...req.references].slice(0, spec.maxInputImages);
    const body = {
      contents: [
        {
          role: "user",
          parts: [
            ...images.map((i) => ({ inline_data: { mime_type: i.mimeType, data: i.data.toString("base64") } })),
            { text: req.prompt },
          ],
        },
      ],
      generationConfig: {
        responseModalities: ["IMAGE"],
        imageConfig: { aspectRatio: req.size.aspect, imageSize: req.size.resolution },
        ...(req.seed !== undefined ? { seed: req.seed } : {}),
      },
      ...spec.extraBody,
    };
    const url = `https://generativelanguage.googleapis.com/v1/models/${spec.providerModel}:generateContent`;
    const res = await postJson<GeminiResponse>("gemini", url, body, { "x-goog-api-key": key }, req.signal);
    if (res.promptFeedback?.blockReason) throw new ProviderBlockedError("gemini", `Prompt blocked: ${res.promptFeedback.blockReason}`);
    const cand = res.candidates?.[0];
    const parts = cand?.content?.parts ?? [];
    const out = parts.flatMap((p) => {
      const d = p.inlineData ?? (p.inline_data ? { mimeType: p.inline_data.mime_type, data: p.inline_data.data } : undefined);
      return d ? [{ data: Buffer.from(d.data, "base64"), mimeType: d.mimeType }] : [];
    });
    if (!out.length) {
      const reason = cand?.finishReason ?? "no image part";
      if (BLOCK_REASONS.has(reason)) throw new ProviderBlockedError("gemini", `Image blocked: ${reason}`);
      throw new ProviderBlockedError("gemini", `Gemini returned no image (${reason})`);
    }
    return { images: out.slice(0, req.count), costUsd: estimateCost(spec, { ...req, count: 1 }), providerRequestId: res.responseId };
  }
}
