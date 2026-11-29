import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { env } from "../env";
import { poolConfig } from "./client";

const here = path.dirname(fileURLToPath(import.meta.url));
export const migrationsFolder = path.resolve(here, "../../drizzle");

/** An arbitrary constant: the advisory lock that keeps two deploys from migrating at once. */
const MIGRATION_LOCK = 7_130_412_281;

/**
 * Where migrations run: DATABASE_MIGRATION_URL when set. Otherwise
 * DATABASE_URL, except that Supabase's transaction pooler (port 6543) is
 * swapped for session mode on the same host (port 5432), which Supabase
 * recommends for migrations and which keeps the migration lock working.
 */
export function migrationUrl(): string {
  const e = env();
  if (e.DATABASE_MIGRATION_URL) return e.DATABASE_MIGRATION_URL;
  try {
    const u = new URL(e.DATABASE_URL);
    if (u.hostname.endsWith(".pooler.supabase.com") && u.port === "6543") {
      u.port = "5432";
      return u.toString();
    }
  } catch {
    // poolConfig reports a malformed URL.
  }
  return e.DATABASE_URL;
}

/** Session-level locks only hold on a connection that keeps its session, so not through a transaction pooler. */
function keepsSession(url: string): boolean {
  try {
    return new URL(url).port !== "6543";
  } catch {
    return false;
  }
}

/** Apply pending migrations on a connection of its own, one deploy at a time. */
export async function runMigrations(url = migrationUrl()): Promise<void> {
  const client = new pg.Client(poolConfig(url, { max: 1 }));
  await client.connect();
  const lock = keepsSession(url);
  try {
    if (lock) {
      // Another deploy may be migrating right now; wait up to three minutes for it.
      let got = false;
      for (let i = 0; i < 90 && !got; i++) {
        const res = await client.query<{ ok: boolean }>("select pg_try_advisory_lock($1) as ok", [MIGRATION_LOCK]);
        got = Boolean(res.rows[0]?.ok);
        if (!got) await new Promise((r) => setTimeout(r, 2000));
      }
      if (!got) throw new Error("Another deployment has been applying database migrations for 3 minutes. Redeploy once it finishes.");
    }
    await migrate(drizzle(client), { migrationsFolder });
  } finally {
    if (lock) await client.query("select pg_advisory_unlock($1)", [MIGRATION_LOCK]).catch(() => {});
    await client.end();
  }
}
