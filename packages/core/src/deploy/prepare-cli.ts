/**
 * Runs before `next build` on Vercel (see apps/web/vercel.json):
 *
 * 1. Stops the deployment with a readable list if required settings are
 *    missing, instead of building an app that fails at runtime.
 * 2. On production builds, applies database migrations and seeds presets,
 *    credit packs and admin roles (all idempotent). Preview builds skip this
 *    so unmerged branches never change the production schema; set
 *    MIGRATE_ON_BUILD=true for a preview that has its own database.
 * 3. Creates the private Supabase Storage bucket if it doesn't exist.
 *
 * Locally: `pnpm deploy:prepare` runs the same checks against your .env.
 */
import { productionProblems, readEnv } from "../env";

const e = readEnv();
const vercelEnv = process.env.VERCEL_ENV;
const isProductionBuild = vercelEnv ? vercelEnv === "production" : e.NODE_ENV === "production";
const migrate = isProductionBuild || process.env.MIGRATE_ON_BUILD === "true";

const problems = productionProblems({ ...e, NODE_ENV: "production" });
if (problems.length) {
  console.error("\nThis deployment isn't configured yet. Add these in Vercel (Settings, Environment Variables), then redeploy:\n");
  for (const p of problems) console.error(`  - ${p}`);
  console.error("\nSee docs/deploy-vercel-supabase.md.\n");
  process.exit(1);
}
console.log(`[deploy] settings look complete (jobs: ${e.JOB_RUNNER}, storage: ${e.STORAGE_DRIVER}, email: ${e.EMAIL_DRIVER})`);
if (e.ALLOW_MOCK_DRIVERS_IN_PRODUCTION) {
  console.warn(
    "[deploy] DEMO MODE: mock providers, placeholder images and free checkout credits. Keep this deployment private (Deployment Protection: All Deployments).",
  );
}

if (migrate) {
  const { runMigrations } = await import("../db/migrate");
  const { seedAll } = await import("../db/seed");
  const { closeDb } = await import("../db/client");
  await runMigrations();
  console.log("[deploy] database migrations applied");
  await seedAll();
  console.log("[deploy] presets, credit packs and admin roles seeded");
  await closeDb();
} else {
  console.log(`[deploy] skipping migrations for this ${vercelEnv ?? "local"} build (they run on production builds)`);
}

if (e.STORAGE_DRIVER === "supabase") {
  const { SupabaseStorage } = await import("../storage/supabase");
  const result = await new SupabaseStorage().ensureBucket();
  console.log(`[deploy] storage bucket "${e.SUPABASE_STORAGE_BUCKET}" ${result === "created" ? "created (private)" : "is ready"}`);
}
