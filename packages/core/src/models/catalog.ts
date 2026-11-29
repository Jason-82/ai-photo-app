import { readFileSync } from "node:fs";
import { env, rootPath } from "../env";
import type { ModelSpec } from "./types";

/**
 * Candidate image models from the spec (late November 2026). Models change
 * monthly, so this is data, not code: override or extend it with a JSON file
 * (MODEL_CATALOG_FILE) without touching the pipeline.
 *
 * `verified: false` means the provider id and request fields have not yet been
 * exercised with a live call; run `pnpm bakeoff smoke --model <key>` with a key
 * set before relying on one.
 */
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
    verified: true,
  },
  {
    key: "nano-banana-2.1",
    label: "Nano Banana 2.1",
    maker: "Google",
    driver: "gemini",
    providerModel: "gemini-3.1-flash-image",
    maxInputImages: 14,
    supportsMask: false,
    maxPerCall: 1,
    resolutions: ["1K", "2K", "4K"],
    pricing: { perImage: { "1K": 0.034, "2K": 0.05, "4K": 0.113 } },
    verified: false,
    notes: "Content credentials (C2PA) and SynthID on output. Batch mode is half price but not instant.",
  },
  {
    key: "nano-banana-2.1@openrouter",
    label: "Nano Banana 2.1 (OpenRouter)",
    maker: "Google",
    driver: "openrouter",
    providerModel: "google/gemini-3.1-flash-image",
    maxInputImages: 14,
    supportsMask: false,
    maxPerCall: 1,
    resolutions: ["1K", "2K", "4K"],
    pricing: { perImage: { "1K": 0.034, "2K": 0.05, "4K": 0.113 } },
    verified: false,
  },
  {
    key: "gpt-image-2.6-sunburst",
    label: "GPT Image 2.6 Sunburst",
    maker: "OpenAI",
    driver: "openai",
    providerModel: "gpt-image-2.6-sunburst",
    maxInputImages: 16,
    supportsMask: true,
    maxPerCall: 4,
    resolutions: ["1K", "2K"],
    pricing: { perImage: { "1K": 0.044, "2K": 0.066 } },
    extraBody: { quality: "medium", input_fidelity: "high" },
    verified: false,
    notes: "Billed by tokens; the per-image price is the spec's medium-quality 1024 px estimate.",
  },
  {
    key: "gpt-image-2.6-flare",
    label: "GPT Image 2.6 Flare",
    maker: "OpenAI",
    driver: "openai",
    providerModel: "gpt-image-2.6-flare",
    maxInputImages: 16,
    supportsMask: true,
    maxPerCall: 4,
    resolutions: ["1K", "2K"],
    pricing: { perImage: { "1K": 0.044, "2K": 0.066 } },
    extraBody: { quality: "medium", input_fidelity: "high" },
    verified: false,
  },
  {
    key: "flux-3-image@openrouter",
    label: "FLUX 3 Image (OpenRouter)",
    maker: "Black Forest Labs",
    driver: "openrouter",
    providerModel: "black-forest-labs/flux-3-image",
    maxInputImages: 10,
    supportsMask: false,
    maxPerCall: 1,
    resolutions: ["1K", "2K", "4K"],
    pricing: { perImage: { "1K": 0.041, "2K": 0.041, "4K": 0.082 } },
    verified: false,
  },
  {
    key: "seedream-5.5@fal",
    label: "Seedream 5.5 (fal)",
    maker: "ByteDance",
    driver: "fal",
    providerModel: "fal-ai/bytedance/seedream/v5.5/edit",
    maxInputImages: 10,
    supportsMask: false,
    maxPerCall: 4,
    resolutions: ["1K", "2K"],
    pricing: { perImage: { "1K": 0.035, "2K": 0.035 }, perInputImage: 0.008 },
    verified: false,
    notes: "2K maximum output. Transparent PNG output available.",
  },
  {
    key: "mai-image-2.7-flash@fal",
    label: "MAI-Image-2.7 Flash (drafts)",
    maker: "Microsoft",
    driver: "fal",
    providerModel: "fal-ai/microsoft/mai-image-2.7-flash/edit",
    maxInputImages: 4,
    supportsMask: false,
    maxPerCall: 4,
    resolutions: ["1K"],
    pricing: { perImage: { "1K": 0.01 } },
    verified: false,
    notes: "Preview. For cheap drafts in the draft-then-render pattern.",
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
  if (!m) throw new Error(`Unknown model "${key}". Known: ${catalog().map((x) => x.key).join(", ")}`);
  return m;
}

export function primaryModel(): ModelSpec {
  return getModel(env().PRIMARY_MODEL);
}

export function fallbackModel(): ModelSpec | undefined {
  const k = env().FALLBACK_MODEL;
  return k ? getModel(k) : undefined;
}
