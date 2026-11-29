import { rm } from "node:fs/promises";
import { eq, sql } from "drizzle-orm";
import { MockLivenessService } from "../src/checks";
import { getDb } from "../src/db/client";
import { runMigrations } from "../src/db/migrate";
import { users } from "../src/db/schema";
import { seedAll } from "../src/db/seed";
import { resetEnvCache, rootPath } from "../src/env";
import { completeLiveness, startLiveness } from "../src/pipeline/verification";
import { setStorageForTests } from "../src/storage";
import { confirmAge, recordConsents } from "../src/users";
import { portrait } from "./fixtures";

export async function resetDatabase(): Promise<void> {
  const db = getDb();
  await db.execute(sql`DROP SCHEMA IF EXISTS public CASCADE`);
  await db.execute(sql`DROP SCHEMA IF EXISTS drizzle CASCADE`);
  await db.execute(sql`DROP SCHEMA IF EXISTS pgboss CASCADE`);
  await db.execute(sql`CREATE SCHEMA public`);
  await runMigrations();
  await seedAll();
  await rm(rootPath(".data/test-storage"), { recursive: true, force: true });
  setStorageForTests(undefined);
}

export function setEnv(vars: Record<string, string | undefined>): void {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetEnvCache();
}

/** A user who has signed up, confirmed age, consented and passed the (mock) selfie check. */
export async function verifiedUser(email = `user-${crypto.randomUUID().slice(0, 8)}@example.com`) {
  const [u] = await getDb().insert(users).values({ email, name: "Test User", emailVerified: true }).returning();
  await confirmAge(u!.id);
  await recordConsents(u!.id, { ip: "127.0.0.1", userAgent: "vitest" });
  const session = await startLiveness(u!.id);
  await new MockLivenessService().attachCapture(session.sessionId, await portrait());
  await completeLiveness(u!.id, session.sessionId);
  const [fresh] = await getDb().select().from(users).where(eq(users.id, u!.id));
  return fresh!;
}
