import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import Stripe from "stripe";
import { grantCredits } from "../credits/ledger";
import { getDb } from "../db/client";
import { creditLedger, type creditPacks, flags, stripeEvents, users } from "../db/schema";
import { env } from "../env";
import { recordEvent } from "../events";

export type CreditPack = typeof creditPacks.$inferSelect;

export type PaymentEvent =
  | { kind: "paid"; eventId: string; paymentId: string; userId: string; packId: string; credits: number; amountCents: number }
  | { kind: "refunded"; eventId: string; paymentId: string }
  | { kind: "ignored"; eventId: string; type: string };

export interface PaymentsService {
  readonly provider: "stripe" | "mock";
  createCheckout(input: { userId: string; email: string; pack: CreditPack }): Promise<{ url: string }>;
  parseWebhook(rawBody: string, signature: string | null): Promise<PaymentEvent>;
}

class StripePayments implements PaymentsService {
  readonly provider = "stripe" as const;
  private readonly stripe = new Stripe(env().STRIPE_SECRET_KEY ?? "");

  async createCheckout({ userId, email, pack }: { userId: string; email: string; pack: CreditPack }) {
    const metadata = { userId, packId: pack.id, credits: String(pack.credits) };
    const session = await this.stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [
        pack.stripePriceId
          ? { price: pack.stripePriceId, quantity: 1 }
          : {
              price_data: {
                currency: pack.currency,
                unit_amount: pack.priceCents,
                product_data: { name: `${pack.credits} credits (${pack.name})` },
              },
              quantity: 1,
            },
      ],
      client_reference_id: userId,
      customer_email: email,
      metadata,
      payment_intent_data: { metadata },
      success_url: `${env().APP_URL}/credits?purchase=success`,
      cancel_url: `${env().APP_URL}/credits?purchase=cancelled`,
    });
    if (!session.url) throw new Error("Stripe returned no checkout URL");
    return { url: session.url };
  }

  async parseWebhook(rawBody: string, signature: string | null): Promise<PaymentEvent> {
    if (!signature) throw new Error("Missing Stripe-Signature header");
    const event = this.stripe.webhooks.constructEvent(rawBody, signature, env().STRIPE_WEBHOOK_SECRET ?? "");
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
      const s = event.data.object;
      if (s.payment_status !== "paid") return { kind: "ignored", eventId: event.id, type: `${event.type}:${s.payment_status}` };
      const paymentId = typeof s.payment_intent === "string" ? s.payment_intent : (s.payment_intent?.id ?? s.id);
      return {
        kind: "paid",
        eventId: event.id,
        paymentId,
        userId: s.metadata?.userId ?? s.client_reference_id ?? "",
        packId: s.metadata?.packId ?? "",
        credits: Number(s.metadata?.credits ?? 0),
        amountCents: s.amount_total ?? 0,
      };
    }
    if (event.type === "charge.refunded") {
      const c = event.data.object;
      const paymentId = typeof c.payment_intent === "string" ? c.payment_intent : (c.payment_intent?.id ?? "");
      return { kind: "refunded", eventId: event.id, paymentId };
    }
    return { kind: "ignored", eventId: event.id, type: event.type };
  }
}

/** Development checkout: a local "pay" page, HMAC-signed so the amount can't be edited. */
class MockPayments implements PaymentsService {
  readonly provider = "mock" as const;

  async createCheckout({ userId, pack }: { userId: string; email: string; pack: CreditPack }) {
    const session = randomUUID();
    const sig = mockSignature(userId, pack.id, session);
    const q = new URLSearchParams({ pack: pack.id, session, sig });
    return { url: `${env().APP_URL}/dev/checkout?${q.toString()}` };
  }

  async parseWebhook(): Promise<PaymentEvent> {
    throw new Error("The mock payments driver has no webhooks");
  }
}

export function mockSignature(userId: string, packId: string, session: string): string {
  return createHmac("sha256", env().BETTER_AUTH_SECRET).update(`${userId}:${packId}:${session}`).digest("base64url");
}

export function verifyMockSignature(userId: string, packId: string, session: string, sig: string): boolean {
  const a = Buffer.from(mockSignature(userId, packId, session));
  const b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b);
}

let instance: PaymentsService | undefined;
export function getPayments(): PaymentsService {
  instance ??= env().PAYMENTS_DRIVER === "stripe" ? new StripePayments() : new MockPayments();
  return instance;
}

/**
 * Apply a payment event exactly once: the event id is recorded in
 * stripe_events in the same transaction that grants the credits, and the
 * ledger's unique payment id is a second guard.
 */
export async function applyPaymentEvent(ev: PaymentEvent): Promise<"applied" | "duplicate" | "ignored"> {
  if (ev.kind === "ignored") return "ignored";
  return getDb().transaction(async (tx) => {
    const inserted = await tx
      .insert(stripeEvents)
      .values({ id: ev.eventId, type: ev.kind })
      .onConflictDoNothing()
      .returning({ id: stripeEvents.id });
    if (!inserted.length) return "duplicate";
    if (ev.kind === "paid") {
      if (!ev.userId || ev.credits <= 0) throw new Error(`Payment ${ev.paymentId} has no user or credits in metadata`);
      const dupe = await tx
        .select({ id: creditLedger.id })
        .from(creditLedger)
        .where(eq(creditLedger.stripePaymentId, ev.paymentId))
        .limit(1);
      if (dupe.length) return "duplicate";
      await grantCredits(tx, ev.userId, ev.credits, "purchase", { stripePaymentId: ev.paymentId, note: `pack ${ev.packId}` });
      await recordEvent(ev.userId, "credits_purchased", { packId: ev.packId, credits: ev.credits, amountCents: ev.amountCents }, tx);
      return "applied";
    }
    // Refund: take back the credits if still unspent; otherwise flag for review.
    const [purchase] = await tx
      .select()
      .from(creditLedger)
      .where(and(eq(creditLedger.stripePaymentId, ev.paymentId), eq(creditLedger.reason, "purchase")))
      .limit(1);
    if (!purchase) return "ignored";
    const [u] = await tx.select({ credits: users.credits }).from(users).where(eq(users.id, purchase.userId));
    const take = Math.min(purchase.delta, u?.credits ?? 0);
    if (take > 0) {
      const [row] = await tx
        .update(users)
        .set({ credits: sql`${users.credits} - ${take}` })
        .where(eq(users.id, purchase.userId))
        .returning({ credits: users.credits });
      await tx.insert(creditLedger).values({
        userId: purchase.userId,
        delta: -take,
        balanceAfter: row?.credits ?? 0,
        reason: "chargeback",
        stripePaymentId: `${ev.paymentId}:refund`,
        note: "payment refunded",
      });
    }
    if (take < purchase.delta) {
      await tx.insert(flags).values({
        objectType: "request",
        objectId: purchase.id,
        userId: purchase.userId,
        reason: "refund_after_spend",
        source: "auto",
        details: { paymentId: ev.paymentId, unrecovered: purchase.delta - take },
      });
    }
    return "applied";
  });
}
