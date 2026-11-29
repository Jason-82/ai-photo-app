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

type ImagesResponse = { id?: string; data?: { b64_json?: string; url?: string; media_type?: string }[]; usage?: { cost?: number } };
type ChatResponse = {
  id?: string;
  choices?: { finish_reason?: string; message?: { images?: { image_url: { url: string } }[]; refusal?: string | null } }[];
  usage?: { cost?: number };
};

/**
 * OpenRouter. Image models such as FLUX 3 use the dedicated images endpoint
 * (POST /api/v1/images, one image per call); models that only offer image
 * output through chat completions use apiStyle "chat".
 */
export class OpenRouterDriver implements ImageModelDriver {
  readonly name = "openrouter" as const;

  async generate(spec: ModelSpec, req: GenerateRequest): Promise<GenerateResult> {
    const key = env().OPENROUTER_API_KEY;
    if (!key) throw new Error("OPENROUTER_API_KEY is not set");
    const headers = { authorization: `Bearer ${key}`, "http-referer": env().APP_URL, "x-title": env().APP_NAME };
    const images = [...(req.base ? [req.base] : []), ...req.references].slice(0, spec.maxInputImages);
    const refs = images.map((i) => ({ type: "image_url", image_url: { url: toDataUri(i.data, i.mimeType) } }));

    if ((spec.apiStyle ?? "images") === "images") {
      const res = await postJson<ImagesResponse>(
        "openrouter",
        "https://openrouter.ai/api/v1/images",
        {
          model: spec.providerModel,
          prompt: req.prompt,
          input_references: refs,
          resolution: req.size.resolution,
          aspect_ratio: req.size.aspect,
          n: 1,
          ...(req.seed !== undefined ? { seed: req.seed } : {}),
          ...spec.extraBody,
        },
        headers,
        req.signal,
      );
      const out = await Promise.all(
        (res.data ?? []).map(async (d) =>
          d.b64_json
            ? { data: Buffer.from(d.b64_json, "base64"), mimeType: d.media_type ?? "image/png" }
            : d.url
              ? fetchImage("openrouter", d.url, req.signal)
              : null,
        ),
      );
      const imgs = out.filter((x): x is { data: Buffer; mimeType: string } => Boolean(x));
      if (!imgs.length) throw new ProviderBlockedError("openrouter", "OpenRouter returned no image");
      return {
        images: imgs,
        costUsd: typeof res.usage?.cost === "number" ? res.usage.cost : estimateCost(spec, { ...req, count: imgs.length }),
        providerRequestId: res.id,
      };
    }

    const res = await postJson<ChatResponse>(
      "openrouter",
      "https://openrouter.ai/api/v1/chat/completions",
      {
        model: spec.providerModel,
        messages: [{ role: "user", content: [...refs, { type: "text", text: req.prompt }] }],
        modalities: ["image", "text"],
        image_config: { aspect_ratio: req.size.aspect, image_size: req.size.resolution },
        usage: { include: true },
        ...spec.extraBody,
      },
      headers,
      req.signal,
    );
    const choice = res.choices?.[0];
    const urls = choice?.message?.images?.map((i) => i.image_url.url) ?? [];
    if (!urls.length)
      throw new ProviderBlockedError(
        "openrouter",
        `OpenRouter returned no image (${choice?.message?.refusal ?? choice?.finish_reason ?? "unknown"})`,
      );
    const out = await Promise.all(urls.slice(0, req.count).map((u) => fetchImage("openrouter", u, req.signal)));
    return {
      images: out,
      costUsd: typeof res.usage?.cost === "number" ? res.usage.cost : estimateCost(spec, { ...req, count: out.length }),
      providerRequestId: res.id,
    };
  }
}
