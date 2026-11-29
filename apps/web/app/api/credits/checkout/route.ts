import { getDb } from "@app/core/db/client";
import { creditPacks } from "@app/core/db/schema";
import { NotFoundError } from "@app/core/errors";
import { getPayments } from "@app/core/payments";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { apiUser, json, route } from "@/lib/api";

/** POST /api/credits/checkout: { packId } → { url } of the hosted checkout. */
export const POST = route(async (req) => {
  const user = await apiUser(req, { allowOnboarding: true });
  const { packId } = z.object({ packId: z.string().max(64) }).parse(await req.json());
  const [pack] = await getDb()
    .select()
    .from(creditPacks)
    .where(and(eq(creditPacks.id, packId), eq(creditPacks.active, true)));
  if (!pack) throw new NotFoundError("That pack isn't available");
  return json(await getPayments().createCheckout({ userId: user.id, email: user.email, pack }));
});
