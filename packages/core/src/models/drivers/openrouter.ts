import { env } from "../../env";
import { estimateCost, type GenerateRequest, type GenerateResult, type ImageModelDriver, type ModelSpec, ProviderBlockedError } from "../types";
import { fetchImage, postJson, toDataUri } from "./http";

type ChatResponse = {
  id?: string;
  choices?: {
    finish_reason?: string;
    message?: { content?: string | null; images?: { type: string; image_url: { url: string } }[]; refusal?: string | null };
  }[];
  usage?: { cost?: number };
};

/**
 * OpenRouter image generation through chat completions with image output
 * modality. One call returns one image, so the adapter fans out for count > 1.
 */
export class OpenRouterDriver implements ImageModelDriver {
  readonly name = "openrouter" as const;

  async generate(spec: ModelSpec, req: GenerateRequest): Promise<GenerateResult> {
    const key = env().OPENROUTER_API_KEY;
    if (!key) throw new Error("OPENROUTER_API_KEY is not set");
    const images = [...(req.base ? [req.base] : []), ...req.references].slice(0, spec.maxInputImages);
    const body = {
      model: spec.providerModel,
      messages: [
        {
          role: "user",
          content: [
            ...images.map((i) => ({ type: "image_url", image_url: { url: toDataUri(i.data, i.mimeType) } })),
            { type: "text", text: req.prompt },
          ],
        },
      ],
      modalities: ["image", "text"],
      image_config: { aspect_ratio: req.size.aspect, image_size: req.size.resolution },
      seed: req.seed,
      usage: { include: true },
      ...spec.extraBody,
    };
    const res = await postJson<ChatResponse>(
      "openrouter",
      "https://openrouter.ai/api/v1/chat/completions",
      body,
      { authorization: `Bearer ${key}`, "http-referer": env().APP_URL, "x-title": env().APP_NAME },
      req.signal,
    );
    const choice = res.choices?.[0];
    const urls = choice?.message?.images?.map((i) => i.image_url.url) ?? [];
    if (!urls.length) {
      const why = choice?.message?.refusal ?? choice?.finish_reason ?? "no image returned";
      throw new ProviderBlockedError("openrouter", `OpenRouter returned no image (${why})`);
    }
    const out = await Promise.all(urls.slice(0, req.count).map((u) => fetchImage("openrouter", u, req.signal)));
    return {
      images: out,
      costUsd: typeof res.usage?.cost === "number" ? res.usage.cost : estimateCost(spec, { ...req, count: out.length }),
      providerRequestId: res.id,
    };
  }
}
