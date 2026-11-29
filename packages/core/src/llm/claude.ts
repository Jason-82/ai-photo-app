import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";

let client: Anthropic | undefined;

/** Reads ANTHROPIC_API_KEY (or another configured credential) from the environment. */
export function claude(): Anthropic {
  client ??= new Anthropic({ maxRetries: 2, timeout: 60_000 });
  return client;
}

/** USD per million tokens (input, output) for cost logging. */
const PRICES: Record<string, [number, number]> = {
  "claude-fable-5-2": [8, 40],
  "claude-opus-5-5": [4, 20],
  "claude-opus-5": [5, 25],
  "claude-opus-4-8": [5, 25],
  "claude-sonnet-5-5": [2, 10],
  "claude-sonnet-5": [2, 10],
  "claude-haiku-5-5": [0.1, 0.5],
};

export function claudeCost(
  model: string,
  usage: {
    input_tokens: number;
    output_tokens: number;
    cache_read_input_tokens?: number | null;
    cache_creation_input_tokens?: number | null;
  },
): number {
  const p = PRICES[model];
  if (!p) return 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  return (usage.input_tokens * p[0] + cacheRead * p[0] * 0.1 + cacheWrite * p[0] * 1.25 + usage.output_tokens * p[1]) / 1_000_000;
}

export type StructuredResult<T> = {
  parsed: T | null;
  refused: boolean;
  refusalCategory?: string | null;
  model: string;
  costUsd: number;
};

/**
 * One structured-output call. Uses low effort (these are classification-like
 * tasks), the server-side refusal fallback, and checks stop_reason before
 * reading content. Haiku has no server-side fallback, so it is sent without.
 */
export async function structuredCall<S extends z.ZodType>(opts: {
  model: string;
  system: string;
  content: Anthropic.Beta.BetaContentBlockParam[];
  schema: S;
  maxTokens?: number;
  effort?: "low" | "medium" | "high";
}): Promise<StructuredResult<z.infer<S>>> {
  const useFallback = !opts.model.startsWith("claude-haiku");
  const response = await claude().beta.messages.parse({
    model: opts.model,
    max_tokens: opts.maxTokens ?? 4000,
    ...(useFallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
    system: [{ type: "text", text: opts.system, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: opts.content }],
    output_config: { format: betaZodOutputFormat(opts.schema), effort: opts.effort ?? "low" },
  });
  const costUsd = claudeCost(response.model, response.usage);
  if (response.stop_reason === "refusal") {
    return { parsed: null, refused: true, refusalCategory: response.stop_details?.category ?? null, model: response.model, costUsd };
  }
  return { parsed: (response.parsed_output ?? null) as z.infer<S> | null, refused: false, model: response.model, costUsd };
}
