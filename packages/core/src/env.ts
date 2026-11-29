import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { z } from "zod";

/**
 * Load the monorepo-root .env (if present) without overriding variables that
 * are already set. Next.js only loads .env files from apps/web, and the worker
 * and CLIs run from their own folders, so every process calls this once.
 */
function loadRootEnv(): void {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    if (existsSync(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ dir, "pnpm-workspace.yaml"))) {
      const files = process.env.NODE_ENV === "test" ? [".env.test", ".env"] : [".env"];
      for (const name of files) {
        const file = path.join(/*turbopackIgnore: true*/ dir, name);
        if (!existsSync(/*turbopackIgnore: true*/ file)) continue;
        const parsed = parseEnv(readFileSync(/*turbopackIgnore: true*/ file, "utf8"));
        for (const [key, value] of Object.entries(parsed)) {
          if (process.env[key] === undefined) process.env[key] = value;
        }
      }
      process.env.APP_ROOT_DIR ??= dir;
      return;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
}

loadRootEnv();

const bool = z
  .enum(["true", "false", "1", "0", "yes", "no"])
  .transform((v) => v === "true" || v === "1" || v === "yes");
const num = (def: number) => z.coerce.number().default(def);
const csv = z
  .string()
  .default("")
  .transform((v) =>
    v
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_ROOT_DIR: z.string().default(process.cwd()),
  APP_NAME: z.string().default("Elsewhere"),
  APP_URL: z.string().url().default("http://localhost:3000"),
  DATABASE_URL: z.string().default("postgres://app:app@localhost:5432/app"),

  // Auth
  BETTER_AUTH_SECRET: z.string().default("dev-only-secret-change-me-dev-only-secret"),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  APPLE_CLIENT_ID: z.string().optional(),
  APPLE_CLIENT_SECRET: z.string().optional(),
  APPLE_APP_BUNDLE_IDENTIFIER: z.string().optional(),
  ADMIN_EMAILS: csv,

  // Storage
  STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  STORAGE_LOCAL_DIR: z.string().default(".data/storage"),
  STORAGE_SECRET: z.string().default("dev-only-storage-secret-change-me"),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().default("us-east-1"),
  S3_ENDPOINT: z.string().optional(),
  S3_FORCE_PATH_STYLE: bool.default(false),
  S3_KMS_KEY_ID: z.string().optional(),
  SIGNED_URL_TTL_SECONDS: num(600),

  // Face checks, liveness (AWS Rekognition)
  FACE_DRIVER: z.enum(["mock", "rekognition"]).default("mock"),
  LIVENESS_DRIVER: z.enum(["mock", "rekognition"]).default("mock"),
  AWS_REGION: z.string().default("us-east-1"),
  LIVENESS_AWS_REGION: z.string().optional(),
  LIVENESS_MIN_CONFIDENCE: num(90),
  LIVENESS_IDENTITY_POOL_ID: z.string().optional(),

  // LLM (scene prompt writer + quality judge)
  LLM_DRIVER: z.enum(["mock", "claude"]).default("mock"),
  LLM_PROMPT_MODEL: z.string().default("claude-opus-5-5"),
  LLM_JUDGE_MODEL: z.string().default("claude-opus-5-5"),
  LLM_JUDGE_IMAGE_EDGE: num(1024),

  // Image models
  PRIMARY_MODEL: z.string().default("mock"),
  FALLBACK_MODEL: z.string().default(""),
  MODEL_CATALOG_FILE: z.string().optional(),
  FAL_KEY: z.string().optional(),
  OPENROUTER_API_KEY: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  BYTEPLUS_API_KEY: z.string().optional(),
  XAI_API_KEY: z.string().optional(),
  MODEL_CALL_TIMEOUT_MS: num(90_000),
  MODEL_CONCURRENCY: num(8),

  // Cutout
  CUTOUT_DRIVER: z.enum(["mock", "http", "fal"]).default("mock"),
  CUTOUT_HTTP_URL: z.string().default("http://localhost:8008"),
  CUTOUT_FAL_ENDPOINT: z.string().default("fal-ai/birefnet/v2"),

  // Pipeline thresholds (starting values; tune in the bake-off)
  CANDIDATES_PER_BATCH: num(6),
  RESULTS_PER_REQUEST: num(4),
  MAX_BATCHES: num(2),
  UPLOAD_MATCH_THRESHOLD: num(95),
  LIKENESS_THRESHOLD: num(90),
  CLONE_THRESHOLD: num(80),
  CELEBRITY_MIN_CONFIDENCE: num(90),
  QUALITY_MIN_OVERALL: num(6),
  MODERATION_MIN_CONFIDENCE: num(60),
  MINOR_AGE_HIGH_BELOW: num(18),
  MINOR_AGE_LOW_BELOW: num(13),
  PERSON_COUNT_TOLERANCE_LARGE_GROUPS: num(1),
  BATCH_DEADLINE_MS: num(40_000),
  HARMONIZE: z.enum(["model", "local", "off"]).default("local"),
  DEFAULT_RESOLUTION: z.enum(["1K", "2K", "4K"]).default("2K"),
  ALLOW_KISSING: bool.default(false),
  ALLOW_SWIMWEAR: bool.default(true),

  // Labels
  C2PA_CERT_FILE: z.string().optional(),
  C2PA_KEY_FILE: z.string().optional(),
  C2PA_ALG: z.enum(["es256", "es384", "ps256"]).default("es256"),
  C2PA_TSA_URL: z.string().optional(),
  WATERMARK: z.enum(["off", "trustmark"]).default("off"),

  // Payments
  PAYMENTS_DRIVER: z.enum(["mock", "stripe"]).default("mock"),
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),

  // Email
  EMAIL_DRIVER: z.enum(["dev", "resend"]).default("dev"),
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().default("Elsewhere <hello@example.com>"),
  TAKEDOWN_NOTIFY_EMAILS: csv,

  // Credits and limits
  TRIAL_CREDITS: num(2),
  REQUEST_CREDIT_COST: num(1),
  REFINE_CREDIT_COST: num(1),
  MAX_ACTIVE_REQUESTS_PER_USER: num(2),
  DAILY_REQUEST_LIMIT: num(40),
  UPLOAD_MAX_BYTES: num(15 * 1024 * 1024),
  TAKEDOWN_SLA_HOURS: num(48),
  TAKEDOWN_FORM_LIMIT_PER_HOUR: num(5),
  TURNSTILE_SECRET_KEY: z.string().optional(),
  TURNSTILE_SITE_KEY: z.string().optional(),

  // Retention
  RETENTION_INACTIVE_DAYS: num(365),
  RETENTION_TEMP_HOURS: num(24),
  RETENTION_TAKEDOWN_YEARS: num(3),

  // Mock-driver behaviour (dev and tests only)
  MOCK_LATENCY_MS: num(250),
  MOCK_LIKENESS_FAIL_RATE: num(0.15),
  MOCK_CLONE_RATE: num(0.03),
  MOCK_CELEBRITY_RATE: num(0.02),
  MOCK_MINOR_RATE: num(0),
  MOCK_UNSAFE_RATE: num(0),
  MOCK_UNKNOWN_FACE_MATCHES: bool.default(true),

  // Workers
  WORKER_CONCURRENCY: num(4),
  QUEUE_POLL_SECONDS: num(0.5),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

export function env(): Env {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  const value = parsed.data;
  // `next build` runs with NODE_ENV=production but needs no runtime secrets; check at runtime instead.
  if (value.NODE_ENV === "production" && process.env.NEXT_PHASE !== "phase-production-build") assertProductionReady(value);
  cached = value;
  return value;
}

/** Test helper: re-read process.env on next access. */
export function resetEnvCache(): void {
  cached = undefined;
}

function assertProductionReady(e: Env): void {
  const problems: string[] = [];
  if (e.BETTER_AUTH_SECRET.startsWith("dev-only")) problems.push("BETTER_AUTH_SECRET must be set");
  if (e.STORAGE_SECRET.startsWith("dev-only")) problems.push("STORAGE_SECRET must be set");
  if (e.STORAGE_DRIVER === "s3" && !e.S3_BUCKET) problems.push("S3_BUCKET is required for STORAGE_DRIVER=s3");
  if (e.LLM_DRIVER === "claude" && !process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN)
    problems.push("ANTHROPIC_API_KEY is required for LLM_DRIVER=claude");
  if (e.PAYMENTS_DRIVER === "stripe" && (!e.STRIPE_SECRET_KEY || !e.STRIPE_WEBHOOK_SECRET))
    problems.push("STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET are required for PAYMENTS_DRIVER=stripe");
  if (e.EMAIL_DRIVER === "resend" && !e.RESEND_API_KEY) problems.push("RESEND_API_KEY is required");
  if (process.env.ALLOW_MOCK_DRIVERS_IN_PRODUCTION !== "true") {
    for (const [name, value] of [
      ["FACE_DRIVER", e.FACE_DRIVER],
      ["LIVENESS_DRIVER", e.LIVENESS_DRIVER],
      ["LLM_DRIVER", e.LLM_DRIVER],
      ["CUTOUT_DRIVER", e.CUTOUT_DRIVER],
      ["PAYMENTS_DRIVER", e.PAYMENTS_DRIVER],
    ] as const) {
      if (value === "mock") problems.push(`${name}=mock is not allowed in production`);
    }
    if (e.PRIMARY_MODEL === "mock") problems.push("PRIMARY_MODEL=mock is not allowed in production");
    if (e.EMAIL_DRIVER === "dev") problems.push("EMAIL_DRIVER=dev is not allowed in production");
  }
  if (problems.length) throw new Error(`Production configuration incomplete: ${problems.join("; ")}`);
}

export function rootPath(...parts: string[]): string {
  return path.resolve(/*turbopackIgnore: true*/ env().APP_ROOT_DIR, ...parts);
}

export function isDev(): boolean {
  return env().NODE_ENV !== "production";
}
