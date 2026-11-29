import { applyPaymentEvent, getPayments } from "@app/core/payments";
import type { NextRequest } from "next/server";
import { json } from "@/lib/api";

/** POST /api/webhooks/stripe: payment events, verified by signature and applied exactly once. */
export async function POST(req: NextRequest) {
  const payments = getPayments();
  if (payments.provider !== "stripe") return json({ error: "not configured" }, 404);
  const raw = await req.text();
  let event: Awaited<ReturnType<typeof payments.parseWebhook>>;
  try {
    event = await payments.parseWebhook(raw, req.headers.get("stripe-signature"));
  } catch (err) {
    console.warn("[stripe] bad webhook", (err as Error).message);
    return json({ error: "invalid signature" }, 400);
  }
  try {
    const outcome = await applyPaymentEvent(event);
    return json({ received: true, outcome });
  } catch (err) {
    // A 500 makes Stripe retry, which is what we want for transient failures.
    console.error("[stripe] failed to apply event", event.eventId, err);
    return json({ error: "failed" }, 500);
  }
}
