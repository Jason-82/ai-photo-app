import { getDb } from "@app/core/db/client";
import { creditPacks } from "@app/core/db/schema";
import { applyPaymentEvent, getPayments, verifyMockSignature } from "@app/core/payments";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { ApiError, apiUser, json, route } from "@/lib/api";

/** Development checkout: completes a mock purchase through the same idempotent path as Stripe webhooks. */
export const POST = route(async (req) => {
  if (getPayments().provider !== "mock") throw new ApiError(404, "not_found", "Not found");
  const user = await apiUser(req, { allowOnboarding: true });
  const body = z.object({ pack: z.string(), session: z.string().uuid(), sig: z.string() }).parse(await req.json());
  if (!verifyMockSignature(user.id, body.pack, body.session, body.sig))
    throw new ApiError(400, "bad_signature", "This checkout link isn't valid.");
  const [pack] = await getDb().select().from(creditPacks).where(eq(creditPacks.id, body.pack));
  if (!pack) throw new ApiError(404, "not_found", "Pack not found");
  const outcome = await applyPaymentEvent({
    kind: "paid",
    eventId: `mock_evt_${body.session}`,
    paymentId: `mock_pi_${body.session}`,
    userId: user.id,
    packId: pack.id,
    credits: pack.credits,
    amountCents: pack.priceCents,
  });
  return json({ ok: true, outcome });
});
