import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import { z } from "zod";
import { s3ProviderName } from "./storage/provider-name";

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
          // Blank lines like `BETTER_AUTH_SECRET=` mean "use the default", not "empty".
          if (process.env[key] === undefined && value !== "") process.env[key] = value;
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

/** True when running on Vercel (build or functions). Vercel sets VERCEL=1. */
export function onVercel(): boolean {
  return Boolean(process.env.VERCEL);
}

/**
 * The app's public URL when APP_URL isn't set: on Vercel, the production
 * domain for production deployments and the branch URL for previews.
 */
function platformAppUrl(): string | undefined {
  const v = process.env;
  if (!v.VERCEL) return undefined;
  if (v.VERCEL_ENV === "production" && v.VERCEL_PROJECT_PRODUCTION_URL) return `https://${v.VERCEL_PROJECT_PRODUCTION_URL}`;
  const host = v.VERCEL_BRANCH_URL || v.VERCEL_URL;
  return host ? `https://${host}` : undefined;
}

/**
 * Supabase's Vercel integration syncs POSTGRES_URL (the pooled connection),
 * SUPABASE_URL and SUPABASE_SECRET_KEY. Use them when the app's own names
 * aren't set, so connecting the integration is enough. (Its
 * POSTGRES_URL_NON_POOLING isn't used: a direct Supabase connection can be
 * IPv6-only, and migrations run fine through the pooler.)
 */
function aliasEnv(): void {
  const v = process.env;
  const aliases: [string, string][] = [
    ["DATABASE_URL", "POSTGRES_URL"],
    ["SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL"],
    ["SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"],
  ];
  // process.env stores strings, so only ever assign real values.
  for (const [name, fallback] of aliases) if (!v[name] && v[fallback]) v[name] = v[fallback];
}

const bool = z.enum(["true", "false", "1", "0", "yes", "no"]).transform((v) => v === "true" || v === "1" || v === "yes");
const num = (def: number) => z.coerce.number().default(def);
/** A number with no default; a blank value counts as unset (Number("") would be 0). */
const optionalNum = z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().optional());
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
  /** Set by Vercel ("1") on its builds and functions. */
  VERCEL: z.string().optional(),
  /** Demos only: run with mock providers in production. */
  ALLOW_MOCK_DRIVERS_IN_PRODUCTION: bool.default(false),
  /**
   * Private testing: a real image model while the identity and safety checks
   * (or payments) are still mocks. Only the people in ADMIN_EMAILS can sign in
   * or use the app, because mock checks can't stop pictures of someone else.
   */
  PRIVATE_TEST_MODE: bool.default(false),
  APP_ROOT_DIR: z.string().default(process.cwd()),
  APP_NAME: z.string().default("Elsewhere"),
  APP_URL: z
    .string()
    .url()
    .default(() => platformAppUrl() ?? "http://localhost:3000")
    .transform((u) => u.replace(/\/+$/, "")),
  DATABASE_URL: z.string().default("postgres://app:app@localhost:5432/app"),
  /** Used for migrations; on Supabase, the session pooler (port 5432). Falls back to DATABASE_URL. */
  DATABASE_MIGRATION_URL: z.string().optional(),
  /** auto: TLS for any non-local host; verify: also check the server certificate (set DATABASE_CA_CERT for Supabase). */
  DATABASE_SSL: z.enum(["auto", "off", "require", "verify"]).default("auto"),
  /** The database server's CA certificate (PEM, or the PEM base64-encoded). Supabase: Database settings, SSL Configuration. */
  DATABASE_CA_CERT: z.string().optional(),
  DATABASE_POOL_MAX: z.coerce.number().default(() => (process.env.VERCEL ? 5 : 10)),
  /** Set when the Supabase project has the IPv4 add-on, so its direct connection and dedicated pooler work from Vercel. */
  SUPABASE_IPV4_ADDON: bool.default(false),

  // Background jobs: "queue" runs them on the pg-boss worker (apps/worker);
  // "inline" runs them inside the web app's functions after the response
  // (Next.js after()), with Vercel Cron for schedules and recovery.
  JOB_RUNNER: z.enum(["queue", "inline"]).default(() => (process.env.VERCEL ? "inline" : "queue")),
  /** Vercel Cron sends it as "Authorization: Bearer <CRON_SECRET>". Required with JOB_RUNNER=inline in production. */
  CRON_SECRET: z.string().optional(),

  // Auth
  BETTER_AUTH_SECRET: z.string().default("dev-only-secret-change-me-dev-only-secret"),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  APPLE_CLIENT_ID: z.string().optional(),
  APPLE_CLIENT_SECRET: z.string().optional(),
  APPLE_APP_BUNDLE_IDENTIFIER: z.string().optional(),
  ADMIN_EMAILS: csv,

  // Storage
  STORAGE_DRIVER: z.enum(["local", "s3", "supabase"]).default("local"),
  STORAGE_LOCAL_DIR: z.string().default(".data/storage"),
  STORAGE_SECRET: z.string().default("dev-only-storage-secret-change-me"),
  SUPABASE_URL: z.string().url().optional(),
  /** A Supabase secret key (sb_secret_...) or the legacy service_role key. Server only. */
  SUPABASE_SECRET_KEY: z.string().optional(),
  SUPABASE_STORAGE_BUCKET: z.string().default("app-private"),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().default("us-east-1"),
  S3_ENDPOINT: z.string().optional(),
  S3_FORCE_PATH_STYLE: bool.default(false),
  S3_KMS_KEY_ID: z.string().optional(),
  /** Who stores the files when S3_ENDPOINT isn't a provider the app recognizes (named in the consent text). */
  STORAGE_PROVIDER_NAME: z.string().optional(),
  /** "none" for S3-compatible stores that reject the header (some encrypt everything anyway, like R2 and Supabase). */
  S3_SERVER_SIDE_ENCRYPTION: z.enum(["AES256", "none"]).default("AES256"),
  SIGNED_URL_TTL_SECONDS: num(600),

  // Face checks, liveness (AWS Rekognition)
  FACE_DRIVER: z.enum(["mock", "rekognition"]).default("mock"),
  LIVENESS_DRIVER: z.enum(["mock", "rekognition"]).default("mock"),
  AWS_REGION: z.string().default("us-east-1"),
  /** Read by the AWS SDK itself; listed so the deploy check can tell they're missing. */
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional(),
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
  /**
   * Admins only: split each request's pictures across these models (comma-separated catalog keys), to
   * compare them side by side in the face check panel. Unset: every picture uses PRIMARY_MODEL.
   */
  COMPARE_MODELS: z.string().default(""),
  MODEL_CATALOG_FILE: z.string().optional(),
  FAL_KEY: z.string().optional(),
  OPENROUTER_API_KEY: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  BYTEPLUS_API_KEY: z.string().optional(),
  XAI_API_KEY: z.string().optional(),
  MODEL_CALL_TIMEOUT_MS: num(90_000),
  // At least CANDIDATES_PER_BATCH, so a batch's pictures are made at once (one slow wave, not two).
  MODEL_CONCURRENCY: num(12),

  // Cutout
  CUTOUT_DRIVER: z.enum(["mock", "http", "fal"]).default("mock"),
  CUTOUT_HTTP_URL: z.string().default("http://localhost:8008"),
  CUTOUT_FAL_ENDPOINT: z.string().default("fal-ai/birefnet/v2"),

  // Pipeline thresholds (starting values; tune in the bake-off)
  // 12 pictures, the best 4 shown: more chances for one that looks like the user and like a real photo.
  CANDIDATES_PER_BATCH: num(12),
  RESULTS_PER_REQUEST: num(4),
  MAX_BATCHES: num(2),
  UPLOAD_MATCH_THRESHOLD: num(95),
  /**
   * The default face match pass mark (Rekognition similarity, 0 to 100) for users who haven't chosen
   * their own in Settings. Unset: 99. Ignored with FACE_DRIVER=mock, which always uses 90 (its
   * scores are made up).
   */
  LIKENESS_THRESHOLD: optionalNum,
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
  /** "off" leaves Content Credentials out of new pictures (decide with counsel before a public launch). */
  CONTENT_CREDENTIALS: z.enum(["on", "off"]).default("on"),
  C2PA_CERT_FILE: z.string().optional(),
  C2PA_KEY_FILE: z.string().optional(),
  /** The same certificate chain and key as PEM text (or base64 of the PEM), for hosts without files, like Vercel. */
  C2PA_CERT_PEM: z.string().optional(),
  C2PA_KEY_PEM: z.string().optional(),
  /** Sign with throwaway development certificates in production (demo deployments only; signer shows as untrusted). */
  C2PA_DEV_CERTS: bool.default(false),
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
  /** A request whose runs keep dying (timeouts, crashes) fails with a refund after this many. */
  MAX_REQUEST_ATTEMPTS: num(3),
  WORKER_CONCURRENCY: num(4),
  QUEUE_POLL_SECONDS: num(0.5),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

export function env(): Env {
  if (cached) return cached;
  const value = readEnv();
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
  const problems = productionProblems(e);
  if (problems.length) throw new Error(`Production configuration incomplete: ${problems.join("; ")}`);
}

/**
 * Everything that stops a production deployment from working, as readable
 * messages naming the settings involved (never their values). Checked when
 * the app starts in production, and by the deploy step so a Vercel build
 * fails with this list instead of producing a broken deployment.
 */
export function productionProblems(e: Env): string[] {
  const problems: string[] = [];
  const vercel = Boolean(e.VERCEL);
  if (e.BETTER_AUTH_SECRET.startsWith("dev-only") || e.BETTER_AUTH_SECRET.length < 32)
    problems.push("BETTER_AUTH_SECRET must be set to a random value of at least 32 characters");
  if (e.STORAGE_DRIVER === "local" && !vercel && (e.STORAGE_SECRET.startsWith("dev-only") || e.STORAGE_SECRET.length < 32))
    problems.push("STORAGE_SECRET must be set to a random value of at least 32 characters");
  if (/@localhost[:/]|@127\.0\.0\.1[:/]/.test(e.DATABASE_URL) && vercel)
    problems.push("DATABASE_URL must point at your hosted database (on Supabase: the transaction pooler connection string)");
  problems.push(...databaseUrlProblems(e.DATABASE_URL, vercel && !e.SUPABASE_IPV4_ADDON));
  if (e.STORAGE_DRIVER === "s3" && !e.S3_BUCKET) problems.push("S3_BUCKET is required for STORAGE_DRIVER=s3");
  if (e.STORAGE_DRIVER === "s3" && !s3ProviderName(e.S3_ENDPOINT, e.STORAGE_PROVIDER_NAME))
    problems.push("STORAGE_PROVIDER_NAME is required for this S3_ENDPOINT: the company storing the files is named in the consent text");
  if (e.STORAGE_DRIVER === "supabase" && (!e.SUPABASE_URL || !e.SUPABASE_SECRET_KEY))
    problems.push("SUPABASE_URL and SUPABASE_SECRET_KEY are required for STORAGE_DRIVER=supabase");
  // Vercel's filesystem is read-only and not shared between instances.
  if (e.STORAGE_DRIVER === "local" && vercel)
    problems.push("STORAGE_DRIVER=local can't work on Vercel; use STORAGE_DRIVER=supabase (or s3)");
  // The dev mailbox is switched off in production, so nobody could sign in.
  if (e.EMAIL_DRIVER === "dev" && vercel) problems.push("EMAIL_DRIVER=resend (with RESEND_API_KEY and EMAIL_FROM) is required on Vercel");
  if (e.JOB_RUNNER === "inline" && (!e.CRON_SECRET || e.CRON_SECRET.length < 16))
    problems.push("CRON_SECRET (16+ random characters) is required with JOB_RUNNER=inline, so scheduled jobs can run");
  // Files outside the function bundle can't be read on Vercel.
  if (e.CONTENT_CREDENTIALS === "on") {
    if (vercel && e.C2PA_CERT_FILE && !(e.C2PA_CERT_PEM && e.C2PA_KEY_PEM))
      problems.push("On Vercel, put the C2PA certificate and key in C2PA_CERT_PEM and C2PA_KEY_PEM; C2PA_CERT_FILE can't be read there");
    else if (!((e.C2PA_CERT_FILE && e.C2PA_KEY_FILE) || (e.C2PA_CERT_PEM && e.C2PA_KEY_PEM) || e.C2PA_DEV_CERTS))
      problems.push(
        "Content Credentials need a signing certificate: C2PA_CERT_PEM and C2PA_KEY_PEM (or C2PA_DEV_CERTS=true for a demo, or CONTENT_CREDENTIALS=off)",
      );
  }
  // The consent text and terms promise AI labels on every image; they'd need changing (with counsel) first.
  if (e.CONTENT_CREDENTIALS === "off" && !e.PRIVATE_TEST_MODE)
    problems.push(
      "CONTENT_CREDENTIALS=off is only for private test mode (PRIVATE_TEST_MODE=true): the consent text and terms promise AI labels on every image",
    );
  // Vercel has no AWS role to fall back on, so the SDK needs keys.
  if (
    vercel &&
    (e.FACE_DRIVER === "rekognition" || e.LIVENESS_DRIVER === "rekognition") &&
    !(e.AWS_ACCESS_KEY_ID && e.AWS_SECRET_ACCESS_KEY)
  )
    problems.push("AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY are required for Amazon Rekognition (FACE_DRIVER=rekognition)");
  if (e.LIKENESS_THRESHOLD !== undefined && !(e.LIKENESS_THRESHOLD > 0 && e.LIKENESS_THRESHOLD < 100))
    problems.push("LIKENESS_THRESHOLD is a face match pass mark between 0 and 100, for example 99");
  if (e.LLM_DRIVER === "claude" && !process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN)
    problems.push("ANTHROPIC_API_KEY is required for LLM_DRIVER=claude");
  if (e.PAYMENTS_DRIVER === "stripe" && (!e.STRIPE_SECRET_KEY || !e.STRIPE_WEBHOOK_SECRET))
    problems.push("STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET are required for PAYMENTS_DRIVER=stripe");
  if (e.EMAIL_DRIVER === "resend" && !e.RESEND_API_KEY) problems.push("RESEND_API_KEY is required");
  if (e.EMAIL_DRIVER === "resend" && /@example\.com>?$/.test(e.EMAIL_FROM))
    problems.push("EMAIL_FROM must use a domain you verified in Resend (for a first test: Elsewhere <onboarding@resend.dev>)");
  // Demos may use mocks, but never mock identity and safety checks (or free credits) next to a real image
  // model: the selfie and face checks are what stop people making realistic images of someone else.
  const realImageModel = e.PRIMARY_MODEL !== "mock" || (e.FALLBACK_MODEL !== "" && e.FALLBACK_MODEL !== "mock");
  // Demo mode covers all-mock setups only. Private test mode also allows a real image model, for ADMIN_EMAILS only.
  // Otherwise, once a real image model is set, every production check applies again.
  const demo = e.PRIVATE_TEST_MODE || (e.ALLOW_MOCK_DRIVERS_IN_PRODUCTION && !realImageModel);
  if (e.PRIVATE_TEST_MODE && !e.ADMIN_EMAILS.length)
    problems.push("PRIVATE_TEST_MODE needs ADMIN_EMAILS: only those people can sign in and use the app");
  if (!e.PRIVATE_TEST_MODE && e.ALLOW_MOCK_DRIVERS_IN_PRODUCTION && realImageModel)
    problems.push(
      "ALLOW_MOCK_DRIVERS_IN_PRODUCTION is for all-mock demos. To try a real image model with only ADMIN_EMAILS able to sign in, set PRIVATE_TEST_MODE=true; otherwise remove it (and C2PA_DEV_CERTS)",
    );
  if (!demo) {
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
    if (e.EMAIL_DRIVER === "dev" && !vercel) problems.push("EMAIL_DRIVER=dev is not allowed in production");
    if (e.C2PA_DEV_CERTS) problems.push("C2PA_DEV_CERTS=true is for demos; set C2PA_CERT_PEM and C2PA_KEY_PEM");
  }
  return problems;
}

/** Common mistakes when copying a Supabase connection string, caught before anything tries to connect. */
function databaseUrlProblems(url: string, vercel: boolean): string[] {
  if (/\[YOUR-PASSWORD\]|\[PASSWORD\]/i.test(url))
    return ["DATABASE_URL still contains the [YOUR-PASSWORD] placeholder: put your database password there"];
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return ["DATABASE_URL isn't a valid URL. If the password has special characters, URL-encode them (for example @ as %40)"];
  }
  const problems: string[] = [];
  // db.<ref>.supabase.co is the direct connection (5432) or the dedicated pooler (6543): IPv6 unless you buy the IPv4 add-on.
  if (vercel && /^db\.[a-z0-9]+\.supabase\.co$/.test(u.hostname))
    problems.push(
      "DATABASE_URL uses Supabase's direct connection or dedicated pooler (db.<ref>.supabase.co), which Vercel can't reach over IPv4. Use the shared pooler: Connect, Transaction pooler, a host ending in .pooler.supabase.com, port 6543 (or set SUPABASE_IPV4_ADDON=true if you bought Supabase's IPv4 add-on)",
    );
  if (u.hostname.endsWith(".pooler.supabase.com") && !decodeURIComponent(u.username).includes("."))
    problems.push(
      "DATABASE_URL's user for Supabase's pooler must be postgres.<project-ref>, not just postgres (copy the whole string from Connect)",
    );
  return problems;
}

/** Parse the environment without the production check (for tooling that reports problems itself). */
export function readEnv(): Env {
  aliasEnv();
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  return parsed.data;
}

export function rootPath(...parts: string[]): string {
  return path.resolve(/*turbopackIgnore: true*/ env().APP_ROOT_DIR, ...parts);
}

/**
 * A folder for generated working files (dev certificates, downloaded
 * models): .data/ in the repo, or the temp folder on Vercel, where
 * everything else is read-only.
 */
export function dataPath(...parts: string[]): string {
  if (onVercel()) return path.join(/*turbopackIgnore: true*/ os.tmpdir(), "app-data", ...parts);
  return rootPath(".data", ...parts);
}

export function isDev(): boolean {
  return env().NODE_ENV !== "production";
}
