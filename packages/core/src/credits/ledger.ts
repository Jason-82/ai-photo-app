import { and, desc, eq, gte, sql } from "drizzle-orm";
import { type DbOrTx, getDb } from "../db/client";
import { type CreditReason, creditLedger, users } from "../db/schema";
import { InsufficientCreditsError } from "../errors";

/**
 * Credits: users.credits is the balance, credit_ledger the audit trail. Every
 * change updates both in one transaction, and spends use a conditional update
 * (credits >= n) so two simultaneous requests can never overspend.
 */

export async function grantCredits(
  tx: DbOrTx,
  userId: string,
  amount: number,
  reason: CreditReason,
  refs: { requestId?: string; stripePaymentId?: string; note?: string } = {},
): Promise<number> {
  if (amount <= 0) throw new Error("grantCredits amount must be positive");
  const [row] = await tx
    .update(users)
    .set({ credits: sql`${users.credits} + ${amount}` })
    .where(eq(users.id, userId))
    .returning({ credits: users.credits });
  if (!row) throw new Error(`User ${userId} not found`);
  await tx.insert(creditLedger).values({ userId, delta: amount, balanceAfter: row.credits, reason, ...refs });
  return row.credits;
}

export async function spendCredits(tx: DbOrTx, userId: string, amount: number, reason: CreditReason, requestId: string): Promise<number> {
  if (amount <= 0) return (await balance(userId, tx)) ?? 0;
  const [row] = await tx
    .update(users)
    .set({ credits: sql`${users.credits} - ${amount}` })
    .where(and(eq(users.id, userId), gte(users.credits, amount)))
    .returning({ credits: users.credits });
  if (!row) throw new InsufficientCreditsError();
  await tx.insert(creditLedger).values({ userId, delta: -amount, balanceAfter: row.credits, reason, requestId });
  return row.credits;
}

/** Refund whatever a request was charged, exactly once. */
export async function refundRequest(
  tx: DbOrTx,
  request: { id: string; userId: string; creditsCharged: number },
  note?: string,
): Promise<boolean> {
  if (request.creditsCharged <= 0) return false;
  const existing = await tx
    .select({ id: creditLedger.id })
    .from(creditLedger)
    .where(and(eq(creditLedger.requestId, request.id), eq(creditLedger.reason, "refund")))
    .limit(1);
  if (existing.length) return false;
  await grantCredits(tx, request.userId, request.creditsCharged, "refund", { requestId: request.id, note });
  return true;
}

export async function balance(userId: string, db: DbOrTx = getDb()): Promise<number | undefined> {
  const [row] = await db.select({ credits: users.credits }).from(users).where(eq(users.id, userId));
  return row?.credits;
}

export async function ledgerFor(userId: string, limit = 50) {
  return getDb().select().from(creditLedger).where(eq(creditLedger.userId, userId)).orderBy(desc(creditLedger.createdAt)).limit(limit);
}
