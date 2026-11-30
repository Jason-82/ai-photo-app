import { and, desc, eq, isNull, lt, sql } from "drizzle-orm";
import { BIOMETRIC_CONSENT_VERSION, biometricConsentText, sha256, TERMS_VERSION, termsSummaryText } from "./content/consent";
import { getDb } from "./db/client";
import { type ConsentType, consents, users, verifications } from "./db/schema";
import { env } from "./env";
import { ForbiddenError, NotFoundError, UserError } from "./errors";

export type User = typeof users.$inferSelect;

export type OnboardingStep = "age" | "consent" | "verify" | "done";

export async function getUser(userId: string): Promise<User> {
  const [u] = await getDb().select().from(users).where(eq(users.id, userId));
  if (!u) throw new NotFoundError("Account not found");
  return u;
}

export async function hasConsent(userId: string, type: ConsentType): Promise<boolean> {
  const rows = await getDb()
    .select({ id: consents.id })
    .from(consents)
    .where(and(eq(consents.userId, userId), eq(consents.type, type), isNull(consents.revokedAt)))
    .limit(1);
  return rows.length > 0;
}

export async function currentVerification(userId: string) {
  const [v] = await getDb()
    .select()
    .from(verifications)
    .where(and(eq(verifications.userId, userId), eq(verifications.status, "passed")))
    .orderBy(desc(verifications.verifiedAt))
    .limit(1);
  return v;
}

/** Where a signed-in user is in signup: age, then consent, then the selfie check. */
export async function onboardingStep(user: User): Promise<OnboardingStep> {
  if (!user.ageConfirmedAt) return "age";
  if (!(await hasConsent(user.id, "biometric")) || !(await hasConsent(user.id, "terms"))) return "consent";
  if (!(await currentVerification(user.id))) return "verify";
  return "done";
}

export async function confirmAge(userId: string): Promise<void> {
  await getDb().update(users).set({ ageConfirmedAt: new Date() }).where(eq(users.id, userId));
}

/**
 * Record the terms and the BIPA written release, with the exact text version
 * and a hash of the text shown. Must happen before the first face scan.
 */
export async function recordConsents(userId: string, ctx: { ip?: string | null; userAgent?: string | null }): Promise<void> {
  const rows = [
    { type: "terms" as const, textVersion: TERMS_VERSION, textSha256: sha256(termsSummaryText()) },
    { type: "biometric" as const, textVersion: BIOMETRIC_CONSENT_VERSION, textSha256: sha256(biometricConsentText()) },
  ];
  await getDb()
    .insert(consents)
    .values(rows.map((r) => ({ ...r, userId, ip: ctx.ip ?? null, userAgent: ctx.userAgent?.slice(0, 400) ?? null })));
}

/** Users who haven't confirmed age and consent can be removed: "no checkbox, no account". */
export async function declineConsent(userId: string): Promise<void> {
  const u = await getUser(userId);
  if (u.status !== "onboarding") throw new UserError("not_onboarding", "Use account settings to delete an active account.");
  await getDb().delete(users).where(eq(users.id, userId));
}

/** Throttled "last activity" stamp that drives the 12-month inactivity rule. */
export async function touchActivity(userId: string): Promise<void> {
  await getDb()
    .update(users)
    .set({ lastActiveAt: new Date() })
    .where(and(eq(users.id, userId), lt(users.lastActiveAt, sql`now() - interval '1 hour'`)));
}

export function assertActive(user: User): void {
  if (user.status === "suspended" || user.status === "banned")
    throw new ForbiddenError("Your account is suspended. Contact support if you think this is a mistake.");
  if (user.status === "deleting") throw new ForbiddenError("This account is being deleted.");
  if (user.status !== "active") throw new UserError("onboarding_incomplete", "Finish signing up first.", 409);
}

export function isAdminEmail(email: string): boolean {
  return env()
    .ADMIN_EMAILS.map((e) => e.toLowerCase())
    .includes(email.toLowerCase());
}

export const PRIVATE_TEST_MESSAGE = "This app is in private testing. Only invited accounts can sign in.";

/** In private test mode (PRIVATE_TEST_MODE=true) only the people in ADMIN_EMAILS may sign in and use the app. */
export function mayUseApp(email: string): boolean {
  return !env().PRIVATE_TEST_MODE || isAdminEmail(email);
}
