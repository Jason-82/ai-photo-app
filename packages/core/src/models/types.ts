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

export type DriverName = "mock" | "fal" | "openrouter" | "gemini" | "openai";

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
  pricing: { perImage: Partial<Record<Resolution, number>>; perInputImage?: number };
  /** Extra JSON merged into the provider request body (provider-specific knobs). */
  extraBody?: Record<string, unknown>;
  /** False until the id and request shape are confirmed against the provider's docs with a live call. */
  verified: boolean;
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
  const inputs = req.references.length + (req.base ? 1 : 0);
  return (per + (spec.pricing.perInputImage ?? 0) * inputs) * req.count;
}
