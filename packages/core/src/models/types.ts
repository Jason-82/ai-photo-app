import type { Aspect, Resolution } from "../images/process";

export type GenerateMode =
  /** Redraw the user from reference photos in a new scene (spec: Reimagine). */
  | "reimagine"
  /** Generate the scene around a fixed cutout on a canvas (spec: Keep me exact, pass 1). */
  | "exact_background"
  /** Match light, shadows and color without changing content (Keep me exact, pass 2). */
  | "harmonize"
  /** Edit a previous result per the user's instruction (spec step 7). */
  | "refine";

export type ImageInput = {
  data: Buffer;
  mimeType: "image/png" | "image/jpeg";
  role: "identity" | "base" | "companion_sheet";
  /** Pixel size, when known (fitInputs sets it before each call). */
  width?: number;
  height?: number;
};

/** The spec's adapter interface: generate(mode, references, prompt, size, count). */
export interface GenerateRequest {
  mode: GenerateMode;
  /** Identity references: the user's photos with other people's faces removed. */
  references: ImageInput[];
  /** The image being edited (exact-mode canvas, a refine base, or a harmonize input). */
  base?: ImageInput;
  /** Optional edit mask, white = may change. Used only by mask-capable models. */
  mask?: Buffer;
  prompt: string;
  size: { aspect: Aspect; resolution: Resolution };
  count: number;
  seed?: number;
  signal?: AbortSignal;
  /** Mock-only hints (scene colors, companion count). Real drivers ignore them. */
  hints?: { gradient?: [string, string]; night?: boolean; companions?: number; companionPlacement?: "beside" | "around" | "background" };
}

export interface GeneratedImage {
  data: Buffer;
  mimeType: string;
}

export interface GenerateResult {
  images: GeneratedImage[];
  /** Actual cost when the provider reports it, otherwise the catalog estimate. */
  costUsd: number;
  providerRequestId?: string;
}

export type DriverName = "mock" | "fal" | "openrouter" | "gemini" | "openai" | "byteplus" | "xai";

export interface ModelSpec {
  key: string;
  label: string;
  maker: string;
  driver: DriverName;
  /** Provider-side model id or endpoint id. */
  providerModel: string;
  maxInputImages: number;
  supportsMask: boolean;
  /** Most outputs one call can return (the adapter fans out above this). */
  maxPerCall: number;
  resolutions: Resolution[];
  pricing: {
    perImage: Partial<Record<Resolution, number>>;
    perInputImage?: number;
    /** Providers that bill inputs by size: per started megapixel (1024 × 1024) of each input image. */
    perInputMegapixel?: number;
  };
  /** Most input pixels one call accepts, all images together; inputs are scaled down to fit (see fitInputs). */
  maxInputPixels?: number;
  /** Extra JSON merged into the provider request body (provider-specific knobs). */
  extraBody?: Record<string, unknown>;
  /**
   * How size is requested, where providers differ:
   * resolution_aspect = { resolution: "2K", aspect_ratio: "4:5" }; image_size_wh = { image_size: { width, height } };
   * none = the model follows the input image.
   */
  sizeStyle?: "resolution_aspect" | "image_size_wh" | "none";
  /** resolution_aspect: the provider's own value for each resolution, where it differs (e.g. "2k"). */
  resolutionValues?: Partial<Record<Resolution, string>>;
  /** resolution_aspect: an aspect to request instead when the model lacks one; the pipeline crops to the real aspect. */
  aspectFallback?: Partial<Record<Aspect, string>>;
  /** image_size_wh: the provider's size rules. Sizes are scaled into range, then rounded to multipleOf (if set). */
  sizeLimits?: { multipleOf?: number; minPixels?: number; maxPixels?: number; minSide?: number; maxSide?: number };
  /** Request fields this endpoint doesn't take (some reject unknown fields). */
  omitFields?: ("seed" | "num_images" | "output_format")[];
  /** OpenRouter only: the dedicated images endpoint or chat completions with image output. */
  apiStyle?: "images" | "chat";
  /**
   * docs-checked: id and request fields match the provider's docs (Nov 29, 2026) but no live call has been made.
   * live-tested: exercised end to end with a real key. unverified: neither.
   */
  status: "unverified" | "docs-checked" | "live-tested";
  notes?: string;
}

export interface ImageModelDriver {
  readonly name: DriverName;
  generate(spec: ModelSpec, req: GenerateRequest): Promise<GenerateResult>;
}

export class ProviderBlockedError extends Error {
  constructor(
    readonly provider: string,
    message: string,
  ) {
    super(message);
    this.name = "ProviderBlockedError";
  }
}

export function estimateCost(spec: ModelSpec, req: Pick<GenerateRequest, "size" | "references" | "base" | "count">): number {
  const per = spec.pricing.perImage[req.size.resolution] ?? Math.max(...Object.values(spec.pricing.perImage).map(Number), 0);
  // Drivers send at most maxInputImages (see falBody), so the estimate counts no more than that.
  const sent = [...(req.base ? [req.base] : []), ...req.references].slice(0, spec.maxInputImages);
  const megapixels = (i: ImageInput) => Math.ceil(((i.width ?? 0) * (i.height ?? 0)) / 1_048_576);
  const inputCost =
    spec.pricing.perInputMegapixel && sent.every((i) => i.width && i.height)
      ? sent.reduce((s, i) => s + megapixels(i) * spec.pricing.perInputMegapixel!, 0)
      : (spec.pricing.perInputImage ?? 0) * sent.length;
  return (per + inputCost) * req.count;
}
