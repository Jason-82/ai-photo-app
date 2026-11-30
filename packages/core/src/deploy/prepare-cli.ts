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

const { modelSetupProblems } = await import("../models/catalog");
// Preview builds often lack secrets kept for Production only (FAL_KEY, say). A preview without the image
// model's key still deploys (making images there fails with a clear error), so it gets a warning instead of
// a failed check on the pull request. Production builds stop.
const modelProblems = modelSetupProblems(e);
const previewBuild = vercelEnv === "preview";
const problems = [...productionProblems({ ...e, NODE_ENV: "production" }), ...(previewBuild ? [] : modelProblems)];
if (previewBuild && modelProblems.length) {
  console.warn("\n[deploy] This preview can't make images until these are set for Preview in Vercel (Production is checked separately):");
  for (const p of modelProblems) console.warn(`  - ${p}`);
  // TEMPORARY DIAGNOSTIC (to be removed): which one, as a pause of 45 s per code, visible in GitHub's status times.
  const first = modelProblems[0]!;
  const code = first.startsWith("PRIMARY_MODEL")
    ? first.includes("isn't a model")
      ? 1
      : 2
    : first.startsWith("FALLBACK_MODEL")
      ? first.includes("isn't a model")
        ? 3
        : 4
      : 5;
  console.warn(`[diag] preview model problem code ${code}`);
  await new Promise((r) => setTimeout(r, code * 45_000));
}
if (problems.length) {
  console.error("\nThis deployment isn't configured yet. Add these in Vercel (Settings, Environment Variables), then redeploy:\n");
  for (const p of problems) console.error(`  - ${p}`);
  console.error("\nSee docs/deploy-vercel-supabase.md.\n");
  process.exit(1);
}
console.log(`[deploy] settings look complete (jobs: ${e.JOB_RUNNER}, storage: ${e.STORAGE_DRIVER}, email: ${e.EMAIL_DRIVER})`);
if (e.PRIVATE_TEST_MODE) {
  console.warn(
    `[deploy] PRIVATE TEST MODE: image model ${e.PRIMARY_MODEL}, and only ADMIN_EMAILS can sign in (the identity checks may still be mocks).`,
  );
} else if (e.ALLOW_MOCK_DRIVERS_IN_PRODUCTION) {
  console.warn(
    "[deploy] DEMO MODE: mock providers, placeholder images and free checkout credits. Keep this deployment private (Deployment Protection: All Deployments).",
  );
}

// The native libraries must load here: Vercel's build image runs the same Amazon Linux 2023 as its functions.
{
  const { c2paBinaryGlibcxx, checkNativeLibraries } = await import("../health");
  const needed = await c2paBinaryGlibcxx();
  if (process.env.VERCEL && needed !== undefined && needed > 29) {
    console.error(
      `\n@contentauth/c2pa-node's Linux binary needs GLIBCXX_3.4.${needed}, but Vercel's runtime (Amazon Linux 2023) stops at 3.4.29, so every result would fail to get its Content Credentials. Keep @contentauth/c2pa-node at 0.9.8 in packages/core/package.json.\n`,
    );
    process.exit(1);
  }
  try {
    await checkNativeLibraries();
  } catch (err) {
    console.error(`\nThe image libraries (sharp, c2pa-node) don't load on this machine: ${(err as Error).message}\n`);
    process.exit(1);
  }
  console.log("[deploy] image libraries load");
}

if (migrate) {
  const { runMigrations } = await import("../db/migrate");
  const { seedAll } = await import("../db/seed");
  const { closeDb } = await import("../db/client");
  try {
    await runMigrations();
    console.log("[deploy] database migrations applied");
    await seedAll();
    console.log("[deploy] presets, credit packs and admin roles seeded");
  } catch (err) {
    console.error(
      `\nCouldn't update the database: ${(err as Error).message}\n\nCheck DATABASE_URL in Vercel: on Supabase, Connect, Transaction pooler, the shared pooler string (host ending in .pooler.supabase.com, port 6543, user postgres.<ref>) with your password in place of [YOUR-PASSWORD]. If another deployment was migrating at the same moment, just redeploy.\n`,
    );
    process.exit(1);
  } finally {
    await closeDb();
  }
} else {
  console.log(`[deploy] skipping migrations for this ${vercelEnv ?? "local"} build (they run on production builds)`);
}

if (e.STORAGE_DRIVER === "supabase") {
  const { SupabaseStorage } = await import("../storage/supabase");
  const result = await new SupabaseStorage().ensureBucket();
  console.log(`[deploy] storage bucket "${e.SUPABASE_STORAGE_BUCKET}" ${result === "created" ? "created (private)" : "is ready"}`);
}
