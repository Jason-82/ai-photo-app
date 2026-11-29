import { sql } from "drizzle-orm";
import { env } from "../env";
import { closeDb, getDb } from "./client";
import { runMigrations } from "./migrate";
import { seedAll } from "./seed";

if (env().NODE_ENV === "production") {
  console.error("Refusing to reset a production database.");
  process.exit(1);
}

const db = getDb();
await db.execute(sql`DROP SCHEMA IF EXISTS public CASCADE`);
await db.execute(sql`DROP SCHEMA IF EXISTS drizzle CASCADE`);
await db.execute(sql`DROP SCHEMA IF EXISTS pgboss CASCADE`);
await db.execute(sql`CREATE SCHEMA public`);
await runMigrations();
await seedAll();
console.log("Database reset, migrated and seeded.");
await closeDb();
