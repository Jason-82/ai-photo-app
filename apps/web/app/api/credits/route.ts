import { ledgerFor } from "@app/core/credits/ledger";
import { getDb } from "@app/core/db/client";
import { creditPacks } from "@app/core/db/schema";
import { asc, eq } from "drizzle-orm";
import { apiUser, json, route } from "@/lib/api";

/** GET /api/credits: balance, packs and recent ledger entries. */
export const GET = route(async (req) => {
  const user = await apiUser(req, { allowOnboarding: true });
  const packs = await getDb().select().from(creditPacks).where(eq(creditPacks.active, true)).orderBy(asc(creditPacks.sortOrder));
  return json({ credits: user.credits, packs, ledger: await ledgerFor(user.id, 30) });
});
