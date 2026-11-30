import { and, eq, isNull } from "drizzle-orm";
import sharp from "sharp";
import { getDb } from "../db/client";
import { type RequestMode, requests, results, users } from "../db/schema";
import { env } from "../env";
import { ForbiddenError, NotFoundError } from "../errors";
import { recordEvent } from "../events";
import { addVisibleMark } from "../images/mark";
import { phash } from "../images/phash";
import { labelImage } from "../labeler/c2pa";
import { applyInvisibleWatermark } from "../labeler/watermark";
import { getStorage, keys } from "../storage";
import { LeaseLostError } from "./lease";
import { isBlockedImage } from "./uploads";

export type DeliverInput = {
  userId: string;
  requestId: string;
  /** The delivering run's attempt number: the result is only stored while that run still holds the request. */
  runAttempts?: number;
  candidateId: string;
  rank: number;
  image: Buffer;
  mode: RequestMode;
  modelLabel: string;
  providerAsset?: { data: Buffer; mimeType: string };
};

/** Whether new pictures carry C2PA Content Credentials (CONTENT_CREDENTIALS, on unless the owner turns it off). */
export function contentCredentialsOn(): boolean {
  return env().CONTENT_CREDENTIALS === "on";
}

/**
 * Spec step 6: every delivered file, preview included, carries C2PA Content
 * Credentials (unless CONTENT_CREDENTIALS=off). Returns null if the image matches
 * the removed-images list, or if another run of the request already delivered
 * this candidate.
 */
export async function deliverResult(input: DeliverInput) {
  const storage = getStorage();
  const resultId = crypto.randomUUID();
  const fullJpeg = await sharp(input.image).flatten({ background: "#fff" }).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
  const hash = await phash(fullJpeg);
  if (await isBlockedImage(hash)) return null;
  const { data: watermarked } = await applyInvisibleWatermark(fullJpeg, resultId);
  const label = contentCredentialsOn();
  const full = label
    ? await labelImage({
        image: watermarked,
        mimeType: "image/jpeg",
        resultRef: resultId,
        mode: input.mode,
        modelLabel: input.modelLabel,
        providerAsset: input.providerAsset,
      })
    : { data: watermarked, manifestLabel: undefined };
  const previewJpeg = await sharp(watermarked).resize({ width: 1080, height: 1350, fit: "inside" }).jpeg({ quality: 84 }).toBuffer();
  const preview = label
    ? await labelImage({
        image: previewJpeg,
        mimeType: "image/jpeg",
        resultRef: resultId,
        mode: input.mode,
        modelLabel: input.modelLabel,
      })
    : { data: previewJpeg, manifestLabel: undefined };
  const meta = await sharp(fullJpeg).metadata();
  const fullKey = keys.resultFull(input.userId, resultId);
  const previewKey = keys.resultPreview(input.userId, resultId);
  await storage.put(fullKey, full.data, "image/jpeg");
  await storage.put(previewKey, preview.data, "image/jpeg");
  const discard = () => Promise.all([storage.delete(fullKey), storage.delete(previewKey)]);
  const row = await getDb().transaction(async (tx) => {
    if (input.runAttempts !== undefined) {
      // Same lock order as finish(): the user, then the request. Waits for a finish() in progress, then re-checks.
      await tx.select({ id: users.id }).from(users).where(eq(users.id, input.userId)).for("key share");
      const [current] = await tx
        .select({ status: requests.status, attempts: requests.attempts })
        .from(requests)
        .where(eq(requests.id, input.requestId))
        .for("share");
      if (!current || current.attempts !== input.runAttempts || ["complete", "partial", "failed", "refused"].includes(current.status))
        return "lost" as const;
    }
    const [inserted] = await tx
      .insert(results)
      .values({
        id: resultId,
        requestId: input.requestId,
        candidateId: input.candidateId,
        userId: input.userId,
        rank: input.rank,
        imageKey: fullKey,
        previewKey,
        c2paManifestId: full.manifestLabel,
        phash: hash,
        width: meta.width ?? 0,
        height: meta.height ?? 0,
      })
      // Another run of the same request already delivered this candidate.
      .onConflictDoNothing({ target: results.candidateId })
      .returning();
    return inserted;
  });
  if (row === "lost") {
    await discard();
    throw new LeaseLostError(input.requestId);
  }
  if (!row) {
    await discard();
    return null;
  }
  return row;
}

/**
 * GET /api/results/{id}/download: the full-resolution file through an expiring
 * link. The visible "AI" mark is off unless the user turns it on; a marked copy
 * is made once (re-signed when Content Credentials are on) and cached.
 */
export async function downloadResult(userId: string, resultId: string, opts: { mark: boolean }) {
  const db = getDb();
  const [r] = await db
    .select()
    .from(results)
    .where(and(eq(results.id, resultId), isNull(results.deletedAt)));
  if (!r) throw new NotFoundError("Photo not found");
  if (r.userId !== userId) throw new ForbiddenError();
  const storage = getStorage();
  let key = r.imageKey;
  if (opts.mark) {
    // A marked copy carries Content Credentials when the result itself does (and they're still on).
    const label = Boolean(r.c2paManifestId) && contentCredentialsOn();
    // A copy made by an older mark, or under the other setting, is made again.
    const markedKey = keys.resultMarked(userId, r.id, label);
    if (r.markedKey !== markedKey || !(await storage.exists(markedKey))) {
      const master = await storage.get(r.imageKey);
      const marked = await addVisibleMark(master, env().APP_NAME);
      const mode = (await db.query.requests.findFirst({
        where: (q, { eq: e }) => e(q.id, r.requestId),
        columns: { mode: true, model: true },
      })) ?? { mode: "reimagine" as const, model: "unknown" };
      const data = label
        ? (
            await labelImage({
              image: marked,
              mimeType: "image/jpeg",
              resultRef: r.id,
              mode: mode.mode,
              modelLabel: mode.model,
              visibleMark: true,
            })
          ).data
        : marked;
      await storage.put(markedKey, data, "image/jpeg");
      await db.update(results).set({ markedKey }).where(eq(results.id, r.id));
      if (r.markedKey && r.markedKey !== markedKey) await storage.delete(r.markedKey).catch(() => {});
    }
    key = markedKey;
  }
  await db
    .update(results)
    .set({ downloadCount: r.downloadCount + 1, firstDownloadedAt: r.firstDownloadedAt ?? new Date() })
    .where(eq(results.id, r.id));
  await recordEvent(userId, "result_downloaded", { resultId: r.id, requestId: r.requestId, mark: opts.mark });
  const name = `${env().APP_NAME.toLowerCase().replace(/\s+/g, "-")}-${r.id.slice(0, 8)}.jpg`;
  return { url: await storage.signedUrl(key, { downloadName: name, expiresInSeconds: 300 }) };
}

export async function deleteResult(userId: string, resultId: string): Promise<void> {
  const db = getDb();
  const [r] = await db
    .select()
    .from(results)
    .where(and(eq(results.id, resultId), eq(results.userId, userId)));
  if (!r) throw new NotFoundError("Photo not found");
  const storage = getStorage();
  // The whole folder: the full file, the preview and every marked copy ever made.
  await storage.deletePrefix(keys.resultPrefix(userId, r.id));
  await db.update(results).set({ deletedAt: new Date() }).where(eq(results.id, r.id));
}
