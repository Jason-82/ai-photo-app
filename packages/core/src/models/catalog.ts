import { readFileSync } from "node:fs";
import { type Env, env, rootPath } from "../env";
import type { DriverName, ModelSpec } from "./types";

/**
 * Candidate image models from the spec. Ids, request fields and prices were
 * checked against each provider's docs on Nov 29, 2026 (status
 * "docs-checked"); none has had a live call yet. Models change monthly, so
 * this is data, not code: override or extend it with a JSON file
 * (MODEL_CATALOG_FILE) without touching the pipeline.
 *
 * Prices are per output image at each resolution, plus per input image where
 * the provider charges for references. The fal entries ("@fal") all run on
 * one FAL_KEY, which is how this deployment is set up. fal's prices differ
 * from buying direct: Nano Banana 2.1 at 2K is $0.0593 on fal against $0.0504
 * from Google. fal entries were re-checked against fal's docs on Nov 30, 2026.
 */
const NB = { "1K": 0.0336, "2K": 0.0504, "4K": 0.113 };
/** fal's billed price for Nano Banana 2.1 (token-billed; measured by fal on Oct 7, 2026). */
const NB_FAL = { "1K": 0.0396, "2K": 0.0593, "4K": 0.1335 };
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
    pricing: { perImage: NB_FAL, perInputImage: 0.002 },
    sizeStyle: "resolution_aspect",
    // 1 is the strictest, 6 the loosest, fal's default "4". The app runs its own moderation too;
    // tighten to "2" if needed, loosen if ordinary swimwear scenes get blocked.
    extraBody: { safety_tolerance: "3" },
    status: "docs-checked",
    notes:
      "Recommended primary: the strongest published likeness evidence (Google's single-character consistency tests). Takes data URIs. No mask: in Keep me exact the frame is regenerated and the person pasted back. thinking_level left at 'medium' (billed like 'minimal').",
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
    // fal's enum is lower case: 768sq, 1k, 1.5k, 2k, 4k.
    resolutionValues: { "1K": "1k", "2K": "2k", "4K": "4k" },
    omitFields: ["seed", "num_images"],
    status: "docs-checked",
    notes: "Flat $0.10 at 2K whatever the number of references. Confirm with one call: fal's FLUX 3 landing page still leads with video.",
  },
  {
    key: "flux-2-pro@fal",
    label: "FLUX.2 [pro] (fal)",
    maker: "Black Forest Labs",
    driver: "fal",
    providerModel: "fal-ai/flux-2-pro/edit",
    maxInputImages: 8,
    supportsMask: false,
    maxPerCall: 1,
    resolutions: ["1K", "2K"],
    // $0.03 for the first output megapixel plus $0.015 for every other megapixel of output and input, rounded up:
    // about $0.075 for a 2K output and $0.015 per started megapixel of each reference photo ($0.045 for a full one).
    pricing: { perImage: { "1K": 0.03, "2K": 0.075 }, perInputImage: 0.045, perInputMegapixel: 0.015 },
    // fal: "up to 9 reference images (9 MP total input)". Three full-size photos, exactly 9 × 1024² pixels, work in
    // production, so that is the cap; fitInputs scales larger sets down together to fit.
    maxInputPixels: 9 * 1024 * 1024,
    sizeStyle: "image_size_wh",
    sizeLimits: { multipleOf: 16, maxPixels: 4_194_304 },
    omitFields: ["num_images"],
    status: "docs-checked",
    notes:
      "Black Forest Labs' photorealism model (fal's model page, Nov 2026): image_urls, image_size {width, height}, seed, output_format; one image per call. The owner's other project used FLUX.2.",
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
    // "Total pixels must be between 921600 and 4624220".
    sizeLimits: { minPixels: 921_600, maxPixels: 4_624_220 },
    status: "docs-checked",
    notes:
      "Recommended fallback: works with the driver as is at every app size. fal charges more than BytePlus direct ($0.012 per input image per output).",
  },
  {
    key: "gpt-image-2.6-flare@fal",
    label: "GPT Image 2.6 Flare (fal)",
    maker: "OpenAI",
    driver: "fal",
    providerModel: "openai/gpt-image-2.6/flare/edit",
    maxInputImages: 16,
    supportsMask: false,
    maxPerCall: 10,
    resolutions: ["1K", "2K"],
    pricing: { perImage: { "1K": 0.045, "2K": 0.09 }, perInputImage: 0.01 },
    sizeStyle: "image_size_wh",
    sizeLimits: { multipleOf: 16, minPixels: 655_360, maxPixels: 8_294_400, maxSide: 3840 },
    // fal defaults both to "high"; medium quality and low reasoning suit background swaps and keep latency down.
    extraBody: { quality: "medium", reasoning_effort: "low", background: "opaque" },
    omitFields: ["seed"],
    status: "docs-checked",
    notes:
      "Token-billed planning prices. A different maker from the primary on the same FAL_KEY. Has mask_url (not sent yet), which would suit Keep me exact once the canvas is 16-px aligned.",
  },
  {
    key: "gpt-image-2.6-sunburst@fal",
    label: "GPT Image 2.6 Sunburst (fal)",
    maker: "OpenAI",
    driver: "fal",
    providerModel: "openai/gpt-image-2.6/sunburst/edit",
    maxInputImages: 16,
    supportsMask: false,
    maxPerCall: 10,
    resolutions: ["1K", "2K"],
    pricing: { perImage: { "1K": 0.045, "2K": 0.09 }, perInputImage: 0.01 },
    sizeStyle: "image_size_wh",
    sizeLimits: { multipleOf: 16, minPixels: 655_360, maxPixels: 8_294_400, maxSide: 3840 },
    extraBody: { quality: "medium", reasoning_effort: "low", background: "opaque" },
    omitFields: ["seed"],
    status: "docs-checked",
    notes: "Same schema and rates as Flare; slower, for more detail. Try it if Flare's likeness falls short.",
  },
  {
    key: "kling-image-4@fal",
    label: "Kling Image 4.0 (fal)",
    maker: "Kling AI",
    driver: "fal",
    providerModel: "kling/v4/image-to-image",
    maxInputImages: 10,
    supportsMask: false,
    maxPerCall: 9,
    resolutions: ["2K", "4K"],
    pricing: { perImage: { "1K": 0.063, "2K": 0.063, "4K": 0.094 }, perInputImage: 0.003 },
    sizeStyle: "resolution_aspect",
    // No 1K and no 4:5: ask for 2K and 3:4, and the pipeline crops.
    resolutionValues: { "1K": "2K" },
    aspectFallback: { "4:5": "3:4" },
    omitFields: ["seed", "output_format"],
    status: "docs-checked",
    notes:
      "Released Nov 17, 2026; strong on natural skin and lighting by fal's account, no independent ranking yet. Best for Reimagine: the 3:4 crop shifts Keep me exact's paste-back. No safety setting.",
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
    pricing: { perImage: { "1K": 0.035, "2K": 0.111 }, perInputImage: 0.008 },
    sizeStyle: "image_size_wh",
    // "Each side must be at least 768 pixels and the total pixel count at most 4,194,304".
    sizeLimits: { minSide: 768, maxPixels: 4_194_304, multipleOf: 16 },
    omitFields: ["seed", "num_images"],
    status: "docs-checked",
    notes:
      "Preview. #1 on a third-party general editing board (Nov 2026), not a likeness test. 2K price inferred from token rates (~$0.139 at 1:1). fal's landing page says up to two references.",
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
    resolutions: ["1K", "2K"],
    pricing: { perImage: { "1K": 0.0103, "2K": 0.033 }, perInputImage: 0.003 },
    sizeStyle: "image_size_wh",
    sizeLimits: { minSide: 768, maxPixels: 4_194_304, multipleOf: 16 },
    omitFields: ["seed", "num_images"],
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

/** For tests: read MODEL_CATALOG_FILE again on the next call. */
export function resetCatalogForTests(): void {
  cache = undefined;
}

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

const KEY_FOR: Record<DriverName, keyof Env | undefined> = {
  mock: undefined,
  fal: "FAL_KEY",
  openrouter: "OPENROUTER_API_KEY",
  gemini: "GEMINI_API_KEY",
  openai: "OPENAI_API_KEY",
  byteplus: "BYTEPLUS_API_KEY",
  xai: "XAI_API_KEY",
};

/**
 * Model settings that would fail on the first photo: an unknown model key, or
 * a missing key for its provider. Checked by the deploy step and /api/health.
 */
/** COMPARE_MODELS as a list of catalog keys (empty when unset). */
export function compareModelKeys(e: Pick<Env, "COMPARE_MODELS"> = env()): string[] {
  return e.COMPARE_MODELS.split(",")
    .map((k) => k.trim())
    .filter(Boolean);
}

/** A model's display name, or its key when the catalog no longer has it (old requests). */
export function modelLabel(key: string): string {
  try {
    return getModel(key).label;
  } catch {
    return key;
  }
}

/**
 * Compare mode as the Generate screen describes it to admins: each model and how many pictures of a
 * batch it makes (pictures take turns, so the first models get one more when the batch doesn't divide
 * evenly). Null when compare mode is off.
 */
export function comparePlan(
  picturesPerBatch: number,
  e: Pick<Env, "COMPARE_MODELS"> = env(),
): { key: string; label: string; pictures: number }[] | null {
  const keys = compareModelKeys(e);
  if (!keys.length) return null;
  return keys.map((key, i) => ({
    key,
    label: modelLabel(key),
    pictures: Math.floor(picturesPerBatch / keys.length) + (i < picturesPerBatch % keys.length ? 1 : 0),
  }));
}

export function modelSetupProblems(e: Env = env()): string[] {
  const problems: string[] = [];
  for (const [name, key] of [
    ["PRIMARY_MODEL", e.PRIMARY_MODEL],
    ["FALLBACK_MODEL", e.FALLBACK_MODEL],
  ] as const) {
    if (!key) continue;
    const spec = catalog().find((x) => x.key === key);
    if (!spec) {
      problems.push(`${name}=${key} isn't a model the app knows (check the spelling; the list is in packages/core/src/models/catalog.ts)`);
      continue;
    }
    const needed = KEY_FOR[spec.driver];
    if (needed && !e[needed]) problems.push(`${name}=${key} needs ${needed}`);
  }
  if (e.CUTOUT_DRIVER === "fal" && !e.FAL_KEY) problems.push("CUTOUT_DRIVER=fal needs FAL_KEY");
  for (const key of compareModelKeys(e)) {
    const spec = catalog().find((x) => x.key === key);
    if (!spec) {
      problems.push(`COMPARE_MODELS has ${key}, which isn't a model the app knows (the list is in packages/core/src/models/catalog.ts)`);
      continue;
    }
    const needed = KEY_FOR[spec.driver];
    if (needed && !e[needed]) problems.push(`COMPARE_MODELS has ${key}, which needs ${needed}`);
  }
  return problems;
}
