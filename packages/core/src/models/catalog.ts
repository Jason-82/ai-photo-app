import { readFileSync } from "node:fs";
import { env, rootPath } from "../env";
import type { ModelSpec } from "./types";

/**
 * Candidate image models from the spec. Ids, request fields and prices were
 * checked against each provider's docs on Nov 29, 2026 (status
 * "docs-checked"); none has had a live call yet. Models change monthly, so
 * this is data, not code: override or extend it with a JSON file
 * (MODEL_CATALOG_FILE) without touching the pipeline.
 *
 * Prices are per output image at each resolution, plus per input image where
 * the provider charges for references. Aggregators (fal, OpenRouter) are for
 * the bake-off; production should call the winner's provider directly.
 */
const NB = { "1K": 0.0336, "2K": 0.0504, "4K": 0.113 };
const FLUX = { "1K": 0.048, "2K": 0.1, "4K": 0.607 };

export const DEFAULT_CATALOG: ModelSpec[] = [
  {
    key: "mock",
    label: "Mock model (no API calls)",
    maker: "local",
    driver: "mock",
    providerModel: "mock",
    maxInputImages: 14,
    supportsMask: true,
    maxPerCall: 8,
    resolutions: ["1K", "2K", "4K"],
    pricing: { perImage: { "1K": 0, "2K": 0, "4K": 0 } },
    status: "live-tested",
  },
  {
    key: "nano-banana-2.1",
    label: "Nano Banana 2.1",
    maker: "Google",
    driver: "gemini",
    providerModel: "gemini-nano-banana-2.1",
    maxInputImages: 14,
    supportsMask: false,
    maxPerCall: 1,
    resolutions: ["1K", "2K", "4K"],
    pricing: { perImage: NB },
    status: "docs-checked",
    notes:
      "SynthID on every output. Batch mode is half price with up to 24 h turnaround. generateContent is now 'legacy' in Google's docs (the Interactions API is the new default) but still supported.",
  },
  {
    key: "nano-banana-2.1@fal",
    label: "Nano Banana 2.1 (fal)",
    maker: "Google",
    driver: "fal",
    providerModel: "google/nano-banana-2.1/edit",
    maxInputImages: 14,
    supportsMask: false,
    maxPerCall: 4,
    resolutions: ["1K", "2K", "4K"],
    pricing: { perImage: NB },
    sizeStyle: "resolution_aspect",
    status: "docs-checked",
  },
  {
    key: "gpt-image-2.6-sunburst",
    label: "GPT Image 2.6 Sunburst",
    maker: "OpenAI",
    driver: "openai",
    providerModel: "gpt-image-2.6-sunburst",
    maxInputImages: 16,
    supportsMask: true,
    maxPerCall: 10,
    resolutions: ["1K", "2K"],
    // Billed by tokens; actual cost is computed from the response's usage. These are planning estimates.
    pricing: { perImage: { "1K": 0.0435, "2K": 0.13 } },
    extraBody: { quality: "medium" },
    status: "docs-checked",
    notes: "Custom sizes (multiples of 16, edge <= 3840). input_fidelity is not documented for 2.6, so it isn't sent.",
  },
  {
    key: "gpt-image-2.6-flare",
    label: "GPT Image 2.6 Flare",
    maker: "OpenAI",
    driver: "openai",
    providerModel: "gpt-image-2.6-flare",
    maxInputImages: 16,
    supportsMask: true,
    maxPerCall: 10,
    resolutions: ["1K", "2K"],
    pricing: { perImage: { "1K": 0.0435, "2K": 0.13 } },
    extraBody: { quality: "medium" },
    status: "docs-checked",
  },
  {
    key: "flux-3-image@openrouter",
    label: "FLUX 3 Image (OpenRouter)",
    maker: "Black Forest Labs",
    driver: "openrouter",
    apiStyle: "images",
    providerModel: "black-forest-labs/flux-3-image",
    maxInputImages: 10,
    supportsMask: false,
    maxPerCall: 1,
    resolutions: ["1K", "2K", "4K"],
    pricing: { perImage: FLUX },
    status: "docs-checked",
    notes: "$0.041 is the 768 px price; 2K is $0.10 and 4K $0.607 per image. Failed generations are not billed.",
  },
  {
    key: "flux-3-image@fal",
    label: "FLUX 3 Image (fal)",
    maker: "Black Forest Labs",
    driver: "fal",
    providerModel: "blackforestlabs/flux-3/edit-image",
    maxInputImages: 10,
    supportsMask: false,
    maxPerCall: 1,
    resolutions: ["1K", "2K", "4K"],
    pricing: { perImage: FLUX },
    sizeStyle: "resolution_aspect",
    status: "docs-checked",
  },
  {
    key: "seedream-5.5",
    label: "Seedream 5.5 (BytePlus)",
    maker: "ByteDance",
    driver: "byteplus",
    providerModel: "dola-seedream-5-5-261028",
    maxInputImages: 10,
    supportsMask: false,
    maxPerCall: 1,
    resolutions: ["1K", "2K"],
    pricing: { perImage: { "1K": 0.02, "2K": 0.035 }, perInputImage: 0.008 },
    // Seedream stamps a visible watermark unless told not to; the app adds its own AI label.
    extraBody: { watermark: false },
    status: "docs-checked",
    notes: "2K maximum. One image per call.",
  },
  {
    key: "seedream-5.5@fal",
    label: "Seedream 5.5 (fal)",
    maker: "ByteDance",
    driver: "fal",
    providerModel: "bytedance/seedream/v5.5/edit",
    maxInputImages: 10,
    supportsMask: false,
    maxPerCall: 6,
    resolutions: ["1K", "2K"],
    pricing: { perImage: { "1K": 0.03, "2K": 0.0405 }, perInputImage: 0.012 },
    sizeStyle: "image_size_wh",
    status: "docs-checked",
    notes: "fal charges more than BytePlus direct ($0.012 per input image per output).",
  },
  {
    key: "mai-image-2.7@fal",
    label: "MAI-Image-2.7 (fal)",
    maker: "Microsoft",
    driver: "fal",
    providerModel: "microsoft/mai-image-2.7/edit",
    maxInputImages: 5,
    supportsMask: false,
    maxPerCall: 1,
    resolutions: ["1K", "2K"],
    pricing: { perImage: { "1K": 0.035, "2K": 0.035 } },
    sizeStyle: "none",
    status: "docs-checked",
    notes: "Preview. Direct access is Microsoft Foundry (/mai/v1/images/edits, up to 5 images, no n parameter).",
  },
  {
    key: "mai-image-2.7-flash@fal",
    label: "MAI-Image-2.7 Flash (fal, drafts)",
    maker: "Microsoft",
    driver: "fal",
    providerModel: "microsoft/mai-image-2.7/flash/edit",
    maxInputImages: 5,
    supportsMask: false,
    maxPerCall: 1,
    resolutions: ["1K"],
    pricing: { perImage: { "1K": 0.01 } },
    sizeStyle: "none",
    status: "docs-checked",
    notes: "Preview. For cheap drafts in the draft-then-render pattern.",
  },
  {
    key: "grok-imagine-image-2.0",
    label: "Grok Imagine Image 2.0",
    maker: "xAI",
    driver: "xai",
    providerModel: "grok-imagine-image-2.0",
    maxInputImages: 5,
    supportsMask: false,
    maxPerCall: 10,
    resolutions: ["1K", "2K"],
    pricing: { perImage: { "1K": 0.04, "2K": 0.06 }, perInputImage: 0.01 },
    extraBody: { quality: "medium" },
    status: "docs-checked",
    notes: "No 4:5 aspect; 3:4 is requested and cropped.",
  },
];

let cache: ModelSpec[] | undefined;

export function catalog(): ModelSpec[] {
  if (cache) return cache;
  const byKey = new Map(DEFAULT_CATALOG.map((m) => [m.key, m]));
  const file = env().MODEL_CATALOG_FILE;
  if (file) {
    const extra = JSON.parse(readFileSync(rootPath(file), "utf8")) as ModelSpec[];
    for (const m of extra) byKey.set(m.key, { ...byKey.get(m.key), ...m });
  }
  cache = [...byKey.values()];
  return cache;
}

export function getModel(key: string): ModelSpec {
  const m = catalog().find((x) => x.key === key);
  if (!m)
    throw new Error(
      `Unknown model "${key}". Known: ${catalog()
        .map((x) => x.key)
        .join(", ")}`,
    );
  return m;
}

export function primaryModel(): ModelSpec {
  return getModel(env().PRIMARY_MODEL);
}

export function fallbackModel(): ModelSpec | undefined {
  const k = env().FALLBACK_MODEL;
  return k ? getModel(k) : undefined;
}
