import { inArray, sql } from "drizzle-orm";
import { PRESET_SEEDS } from "../content/presets";
import { env } from "../env";
import { getDb } from "./client";
import { creditPacks, presets, users } from "./schema";

/**
 * Placeholder credit packs. Pricing is an open decision for the owner; see
 * docs/spec-review.md for the margin math (Stripe's fixed fee matters a lot
 * on small packs).
 */
export const DEFAULT_PACKS = [
  { id: "starter", name: "Starter", credits: 5, priceCents: 499, badge: null, sortOrder: 1 },
  { id: "standard", name: "Standard", credits: 15, priceCents: 1299, badge: "Popular", sortOrder: 2 },
  { id: "big", name: "Big trip", credits: 40, priceCents: 2999, badge: "Best value", sortOrder: 3 },
];

export async function seedPresets(): Promise<void> {
  const db = getDb();
  for (const [i, p] of PRESET_SEEDS.entries()) {
    await db
      .insert(presets)
      .values({
        id: p.id,
        name: p.name,
        description: p.description,
        scene: p.scene,
        timeOfDay: p.timeOfDay,
        lighting: p.lighting,
        cameraStyle: p.cameraStyle,
        tags: p.tags,
        gradient: p.gradient,
        sortOrder: i + 1,
      })
      .onConflictDoNothing();
  }
}

export async function seedPacks(): Promise<void> {
  const db = getDb();
  for (const p of DEFAULT_PACKS) {
    await db.insert(creditPacks).values(p).onConflictDoNothing();
  }
}

/** Promote any existing user whose email is in ADMIN_EMAILS. */
export async function syncAdmins(): Promise<number> {
  const emails = env().ADMIN_EMAILS.map((e) => e.toLowerCase());
  if (!emails.length) return 0;
  const rows = await getDb()
    .update(users)
    .set({ role: "admin" })
    .where(inArray(sql`lower(${users.email})`, emails))
    .returning({ id: users.id });
  return rows.length;
}

export async function seedAll(): Promise<void> {
  await seedPresets();
  await seedPacks();
  await syncAdmins();
}
