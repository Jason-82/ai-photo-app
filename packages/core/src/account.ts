import { desc, eq, inArray } from "drizzle-orm";
import { getDb } from "./db/client";
import { authSessions, consents, creditLedger, requests, results, uploads, users, verifications } from "./db/schema";
import { getEmail, templates } from "./email";
import { audit } from "./events";
import { dispatch } from "./jobs";
import { clampPassMark } from "./pipeline/settings";
import { QUEUES } from "./queue";
import { getStorage, keys } from "./storage";
import { getUser } from "./users";

/**
 * DELETE /api/account. The account is locked and signed out at once; a job
 * then removes every object under the user's storage prefix and the user row
 * (all user-owned rows cascade). Well inside the spec's 30 days.
 */
export async function requestAccountDeletion(userId: string): Promise<void> {
  const db = getDb();
  await db.update(users).set({ status: "deleting", deletionRequestedAt: new Date() }).where(eq(users.id, userId));
  await db.delete(authSessions).where(eq(authSessions.userId, userId));
  await dispatch({ name: QUEUES.accountDelete, data: { userId } });
}

export async function deleteAccountData(userId: string): Promise<{ objects: number }> {
  const db = getDb();
  const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId));
  if (!u) return { objects: 0 };
  const objects = await getStorage().deletePrefix(keys.userPrefix(userId));
  await db.delete(users).where(eq(users.id, userId));
  await audit("system", "account_deleted", { type: "user", id: userId }, { objects });
  try {
    await getEmail().send({ to: u.email, ...templates.accountDeleted() });
  } catch (err) {
    console.error("[account] confirmation email failed", err);
  }
  return { objects };
}

/** A copy of everything we hold about the user (privacy-law access requests). */
export async function exportAccountData(userId: string) {
  const db = getDb();
  const user = await getUser(userId);
  const storage = getStorage();
  const [cons, vers, ups, reqs, res, ledger] = await Promise.all([
    db.select().from(consents).where(eq(consents.userId, userId)),
    db.select().from(verifications).where(eq(verifications.userId, userId)),
    db.select().from(uploads).where(eq(uploads.userId, userId)),
    db.select().from(requests).where(eq(requests.userId, userId)).orderBy(desc(requests.createdAt)),
    db.select().from(results).where(eq(results.userId, userId)),
    db.select().from(creditLedger).where(eq(creditLedger.userId, userId)).orderBy(desc(creditLedger.createdAt)),
  ]);
  const link = (k: string | null | undefined) => (k ? storage.signedUrl(k, { expiresInSeconds: 3600 }) : Promise.resolve(null));
  return {
    exportedAt: new Date().toISOString(),
    account: {
      id: user.id,
      email: user.email,
      name: user.name,
      createdAt: user.createdAt,
      status: user.status,
      credits: user.credits,
      ageConfirmedAt: user.ageConfirmedAt,
      visibleMarkDefault: user.visibleMarkDefault,
      faceMatchPassMark: user.likenessThreshold,
    },
    consents: cons.map((c) => ({ type: c.type, textVersion: c.textVersion, acceptedAt: c.acceptedAt, revokedAt: c.revokedAt })),
    verifications: await Promise.all(
      vers.map(async (v) => ({
        status: v.status,
        verifiedAt: v.verifiedAt,
        livenessScore: v.livenessScore,
        selfie: await link(v.selfieKey),
      })),
    ),
    uploads: await Promise.all(
      ups
        .filter((u) => !u.deletedAt)
        .map(async (u) => ({
          id: u.id,
          status: u.status,
          createdAt: u.createdAt,
          faceMatchScore: u.faceMatchScore,
          photo: await link(u.imageKey),
        })),
    ),
    requests: reqs.map((r) => ({
      id: r.id,
      kind: r.kind,
      createdAt: r.createdAt,
      status: r.status,
      preset: r.scenePreset,
      text: r.userText,
      refine: r.refineText,
      mode: r.mode,
      companions: r.companions,
    })),
    results: await Promise.all(
      res
        .filter((r) => !r.deletedAt)
        .map(async (r) => ({ id: r.id, requestId: r.requestId, createdAt: r.createdAt, file: await link(r.imageKey) })),
    ),
    credits: ledger.map((l) => ({ delta: l.delta, reason: l.reason, at: l.createdAt })),
    note: "Links expire in one hour.",
  };
}

export async function setVisibleMarkDefault(userId: string, on: boolean): Promise<void> {
  await getDb().update(users).set({ visibleMarkDefault: on }).where(eq(users.id, userId));
}

/** The user's own face match pass mark (kept between 90 and 99.9), or null for the default. */
export async function setPassMark(userId: string, mark: number | null): Promise<number | null> {
  const value = mark === null ? null : clampPassMark(mark);
  await getDb().update(users).set({ likenessThreshold: value }).where(eq(users.id, userId));
  return value;
}

export async function usersByIds(ids: string[]) {
  if (!ids.length) return [];
  return getDb().select({ id: users.id, email: users.email }).from(users).where(inArray(users.id, ids));
}
