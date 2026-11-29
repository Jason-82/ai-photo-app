import { attachDatabasePool } from "@vercel/functions";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { env, onVercel } from "../env";
import { pemFromEnv } from "../pem";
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

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "postgres", "db"]);
const SSL_PARAMS = ["sslmode", "sslrootcert", "sslcert", "sslkey", "sslnegotiation", "uselibpqcompat"];

/**
 * Pool settings for a connection string. TLS comes from DATABASE_SSL, not the
 * URL: node-postgres reads `sslmode=require` (which Supabase's Vercel
 * integration adds) as "verify against public CAs", and Supabase's
 * certificates come from its own CA, so those connections would fail.
 *
 * - auto (default): no TLS for local hosts; otherwise TLS, verified against
 *   DATABASE_CA_CERT when it's set, encrypted but unverified when it isn't.
 * - off, require (encrypt only) or verify (system CAs plus DATABASE_CA_CERT).
 */
export function poolConfig(url: string, opts: { max?: number } = {}): pg.PoolConfig {
  const e = env();
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error("The database URL isn't a valid URL. If the password has special characters, URL-encode them (for example @ as %40).");
  }
  const urlMode = u.searchParams.get("sslmode");
  for (const p of SSL_PARAMS) u.searchParams.delete(p);
  let mode = e.DATABASE_SSL;
  if (mode === "auto") {
    const local = LOCAL_HOSTS.has(u.hostname) || u.hostname.endsWith(".local") || u.hostname.endsWith(".internal");
    mode = urlMode === "disable" || (local && !urlMode) ? "off" : e.DATABASE_CA_CERT ? "verify" : "require";
  }
  const ssl: pg.PoolConfig["ssl"] =
    mode === "off"
      ? false
      : mode === "require"
        ? { rejectUnauthorized: false }
        : { rejectUnauthorized: true, ...(e.DATABASE_CA_CERT ? { ca: pemFromEnv(e.DATABASE_CA_CERT) } : {}) };
  return {
    connectionString: u.toString(),
    ssl,
    max: opts.max ?? e.DATABASE_POOL_MAX,
    // Serverless instances sit idle between requests; hand connections back to the pooler soon (Vercel's advice: ~5 s).
    idleTimeoutMillis: onVercel() ? 5_000 : 30_000,
    connectionTimeoutMillis: 15_000,
  };
}

export function getPool(): pg.Pool {
  if (!holder.pool) {
    holder.pool = new pg.Pool(poolConfig(env().DATABASE_URL));
    holder.pool.on("error", (err) => console.error("[db] idle client error", err));
    // Fluid compute suspends idle instances; this closes idle connections first instead of leaking them.
    if (onVercel()) attachDatabasePool(holder.pool);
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
