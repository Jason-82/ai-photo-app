import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { env } from "../env";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
/** Either the pool-level db or an open transaction. */
export type DbOrTx = Db | Tx;

type Holder = { pool?: pg.Pool; db?: Db };
// Survive Next.js dev hot reloads without leaking pools.
const g = globalThis as unknown as { __appDb?: Holder };
g.__appDb ??= {};
const holder = g.__appDb;

export function getPool(): pg.Pool {
  if (!holder.pool) {
    holder.pool = new pg.Pool({
      connectionString: env().DATABASE_URL,
      max: Number(process.env.DATABASE_POOL_MAX ?? 10),
      idleTimeoutMillis: 30_000,
    });
    holder.pool.on("error", (err) => console.error("[db] idle client error", err));
  }
  return holder.pool;
}

export function getDb(): Db {
  holder.db ??= drizzle(getPool(), { schema });
  return holder.db;
}

export async function closeDb(): Promise<void> {
  const pool = holder.pool;
  holder.pool = undefined;
  holder.db = undefined;
  if (pool) await pool.end();
}

export { schema };
