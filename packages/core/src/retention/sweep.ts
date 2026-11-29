import { and, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import { getDb } from "../db/client";
import { candidates, devMailbox, requests, takedownRequests, uploads, users, verifications } from "../db/schema";
import { env } from "../env";
import { recordEvent } from "../events";
import { getStorage, keys } from "../storage";

/**
 * The spec's retention table, enforced on a schedule (see apps/worker):
 * - rejected uploads and all candidate images: 24 hours
 * - selfie, face data and uploads: 12 months without activity
 * - takedown records: 3 years
 * Results stay until the user deletes them or the account.
 */

/** Candidate images (shown or not) and rejected uploads older than RETENTION_TEMP_HOURS. */
export async function sweepTemporary(now = new Date()): Promise<{ candidates: number; uploads: number }> {
  const db = getDb();
  const storage = getStorage();
  const cutoff = new Date(now.getTime() - env().RETENTION_TEMP_HOURS * 3600_000);
  const expiredCands = await db
    .select({ id: candidates.id, imageKey: candidates.imageKey, rawKey: candidates.rawKey })
    .from(candidates)
    .where(
      and(
        lt(candidates.createdAt, cutoff),
        isNull(candidates.imagesPurgedAt),
        or(isNotNull(candidates.imageKey), isNotNull(candidates.rawKey)),
      ),
    )
    .limit(2000);
  for (const c of expiredCands) {
    for (const k of [c.imageKey, c.rawKey]) if (k) await storage.delete(k);
  }
  if (expiredCands.length) {
    await db
      .update(candidates)
      .set({ imageKey: null, rawKey: null, imagesPurgedAt: now })
      .where(
        inArray(
          candidates.id,
          expiredCands.map((c) => c.id),
        ),
      );
  }
  const rejected = await db
    .select({ id: uploads.id, userId: uploads.userId })
    .from(uploads)
    .where(and(eq(uploads.status, "rejected"), lt(uploads.expiresAt, now)))
    .limit(2000);
  for (const u of rejected) await storage.deletePrefix(keys.uploadPrefix(u.userId, u.id));
  if (rejected.length)
    await db.delete(uploads).where(
      inArray(
        uploads.id,
        rejected.map((u) => u.id),
      ),
    );
  await db.delete(devMailbox).where(lt(devMailbox.createdAt, new Date(now.getTime() - 7 * 86400_000)));
  return { candidates: expiredCands.length, uploads: rejected.length };
}

/**
 * Selfie and face data, and uploads, after RETENTION_INACTIVE_DAYS without
 * activity (365 by default, inside BIPA's 3-year limit). Face-comparison
 * scores go too. The user keeps their results and must re-verify to create more.
 */
export async function sweepInactive(now = new Date()): Promise<number> {
  const db = getDb();
  const storage = getStorage();
  const cutoff = new Date(now.getTime() - env().RETENTION_INACTIVE_DAYS * 86400_000);
  const stale = await db
    .select({ id: users.id })
    .from(users)
    .where(and(lt(users.lastActiveAt, cutoff), ne(users.status, "deleting")))
    .limit(500);
  let affected = 0;
  for (const u of stale) {
    const ver = await db
      .select({ id: verifications.id, key: verifications.selfieKey })
      .from(verifications)
      .where(and(eq(verifications.userId, u.id), isNotNull(verifications.selfieKey)));
    const ups = await db
      .select({ id: uploads.id })
      .from(uploads)
      .where(and(eq(uploads.userId, u.id), isNull(uploads.deletedAt)));
    if (!ver.length && !ups.length) continue;
    for (const v of ver) if (v.key) await storage.delete(v.key);
    await db.update(verifications).set({ status: "expired", selfieKey: null }).where(eq(verifications.userId, u.id));
    for (const up of ups) await storage.deletePrefix(keys.uploadPrefix(u.id, up.id));
    await db
      .update(uploads)
      .set({ deletedAt: now, referenceKey: null, cutoutKey: null, faceBox: null, faceMatchScore: null })
      .where(eq(uploads.userId, u.id));
    // Similarity scores are derived from face scans; clear them with the selfie.
    await db.execute(sql`update ${candidates} set likeness_score = null, clone_max_score = null
      where request_id in (select id from ${requests} where user_id = ${u.id})`);
    await db
      .update(users)
      .set({ status: "onboarding" })
      .where(and(eq(users.id, u.id), eq(users.status, "active")));
    await recordEvent(u.id, "face_data_expired", {});
    affected++;
  }
  return affected;
}

/** Takedown records are kept 3 years after resolution, then removed with their evidence. */
export async function sweepTakedowns(now = new Date()): Promise<number> {
  const db = getDb();
  const cutoff = new Date(now.getTime() - env().RETENTION_TAKEDOWN_YEARS * 365 * 86400_000);
  const old = await db
    .select({ id: takedownRequests.id, evidenceKey: takedownRequests.evidenceKey })
    .from(takedownRequests)
    .where(and(isNotNull(takedownRequests.resolvedAt), lt(takedownRequests.resolvedAt, cutoff)));
  for (const t of old) if (t.evidenceKey) await getStorage().delete(t.evidenceKey);
  if (old.length)
    await db.delete(takedownRequests).where(
      inArray(
        takedownRequests.id,
        old.map((t) => t.id),
      ),
    );
  return old.length;
}

export async function sweepAll(now = new Date()) {
  const temp = await sweepTemporary(now);
  const inactive = await sweepInactive(now);
  const takedowns = await sweepTakedowns(now);
  return { ...temp, inactive, takedowns };
}
