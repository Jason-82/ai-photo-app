import { productionProblems, readEnv } from "@app/core/env";
import { NextResponse } from "next/server";

/**
 * GET /api/health: a quick check after deploying. Lists settings that are
 * missing or wrong (names only, never values) and whether the database
 * answers. Open it in a browser; "ok": true means the basics are in place.
 */
export async function GET() {
  const body: {
    ok: boolean;
    demo?: boolean;
    privateTest?: boolean;
    imageModel?: string;
    fallbackModel?: string;
    compareModels?: string[];
    faceChecks?: string;
    problems: string[];
    database?: "ok" | "unreachable";
    imageLibraries?: "ok" | "failed";
  } = { ok: false, problems: [] };
  try {
    const e = readEnv();
    // Demo mode: mock providers (placeholder images, no real identity checks).
    // Private test: a real image model with mock checks, for ADMIN_EMAILS only.
    if (e.PRIVATE_TEST_MODE) body.privateTest = true;
    else if (e.ALLOW_MOCK_DRIVERS_IN_PRODUCTION) body.demo = true;
    // Which image model and face check this deployment uses (names only), to confirm a settings change took.
    body.imageModel = e.PRIMARY_MODEL;
    if (e.FALLBACK_MODEL) body.fallbackModel = e.FALLBACK_MODEL;
    const compare = e.COMPARE_MODELS.split(",")
      .map((k) => k.trim())
      .filter(Boolean);
    if (compare.length) body.compareModels = compare;
    body.faceChecks = e.FACE_DRIVER;
    body.problems = e.NODE_ENV === "production" ? productionProblems(e) : [];
    if (!body.problems.length) {
      const { modelSetupProblems } = await import("@app/core/models/catalog");
      body.problems.push(...modelSetupProblems(e));
    }
    if (!body.problems.length) {
      const { getPool } = await import("@app/core/db/client");
      try {
        await getPool().query("select 1");
        body.database = "ok";
      } catch (err) {
        console.error("[health] database check failed", err);
        body.database = "unreachable";
        body.problems.push("The database didn't answer. Check DATABASE_URL (on Supabase: the transaction pooler string, port 6543).");
      }
    }
    // The native image and Content Credentials libraries must load on this host.
    try {
      const { checkNativeLibraries } = await import("@app/core/health");
      await checkNativeLibraries();
      body.imageLibraries = "ok";
    } catch (err) {
      console.error("[health] native library check failed", err);
      body.imageLibraries = "failed";
      body.problems.push("The image libraries (sharp, c2pa-node) failed to load on this host. See the function logs.");
    }
  } catch (err) {
    body.problems.push((err as Error).message);
  }
  body.ok = body.problems.length === 0;
  return NextResponse.json(body, { status: body.ok ? 200 : 503, headers: { "cache-control": "no-store" } });
}
