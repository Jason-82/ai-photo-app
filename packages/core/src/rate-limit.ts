import { sql } from "drizzle-orm";
import { getDb } from "./db/client";
import { rateLimits } from "./db/schema";

/**
 * Fixed-window counter in Postgres. Returns true when the call is allowed.
 * Good enough for public forms; put a CDN/WAF rule in front for real floods.
 */
export async function rateLimit(key: string, limit: number, windowSeconds: number): Promise<boolean> {
  const windowStart = new Date(Math.floor(Date.now() / (windowSeconds * 1000)) * windowSeconds * 1000);
  const [row] = await getDb()
    .insert(rateLimits)
    .values({ key, windowStart, count: 1 })
    .onConflictDoUpdate({ target: [rateLimits.key, rateLimits.windowStart], set: { count: sql`${rateLimits.count} + 1` } })
    .returning({ count: rateLimits.count });
  return (row?.count ?? 1) <= limit;
}

export async function pruneRateLimits(): Promise<void> {
  await getDb().execute(sql`delete from ${rateLimits} where window_start < now() - interval '2 days'`);
}
