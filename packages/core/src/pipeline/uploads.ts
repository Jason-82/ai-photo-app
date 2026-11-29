import { and, desc, eq, isNull, sql } from "drizzle-orm";
import sharp from "sharp";
import { getFaceService } from "../checks";
import { evaluateModeration } from "../content/policy";
import { cutoutTracked } from "../cutout";
import { getDb } from "../db/client";
import { type FaceBox, flags, imageHashes, uploads } from "../db/schema";
import { env } from "../env";
import { NotFoundError, UserError } from "../errors";
import { alphaBounds, maskBytes } from "../images/compose";
import { phash } from "../images/phash";
import { expandBox, normalizePhoto, pixelateRegions } from "../images/process";
import { dispatch } from "../jobs";
import { QUEUES } from "../queue";
import { getStorage, keys } from "../storage";
import { tracked } from "../telemetry";
import { assertActive, getUser } from "../users";
import { pipelineSettings, REKOGNITION_PRICE } from "./settings";
import { loadSelfie } from "./verification";

export type Upload = typeof uploads.$inferSelect;

const MAX_ACTIVE_UPLOADS = 30;

/** Is this image (or a near copy) on the removed-images blocklist? */
export async function isBlockedImage(hash: string): Promise<boolean> {
  const rows = await getDb()
    .select({ id: imageHashes.id })
    .from(imageHashes)
    .where(sql`bit_count(('x' || ${imageHashes.hash})::bit(64) # ('x' || ${hash})::bit(64)) <= 10`)
    .limit(1);
  return rows.length > 0;
}

/**
 * Spec step 1, run synchronously so the user sees the match result at once.
 * The photo must contain a face matching the verified selfie (>= 95 by
 * default). Every other face is pixelated in the copy that models receive, so
 * nobody else's likeness can leak into a generation.
 */
export async function processUpload(userId: string, file: Buffer): Promise<{ upload: Upload; accepted: boolean; message?: string }> {
  const user = await getUser(userId);
  assertActive(user);
  if (file.length > env().UPLOAD_MAX_BYTES) throw new UserError("too_large", "That photo is too large. The limit is 15 MB.", 413);
  const [{ count }] = (await getDb()
    .select({ count: sql<number>`count(*)::int` })
    .from(uploads)
    .where(and(eq(uploads.userId, userId), eq(uploads.status, "accepted"), isNull(uploads.deletedAt)))) as [{ count: number }];
  if (count >= MAX_ACTIVE_UPLOADS)
    throw new UserError("too_many_uploads", "You have a lot of photos saved. Delete some before adding more.", 409);

  const photo = await normalizePhoto(file);
  const hash = await phash(photo.buffer);
  const settings = pipelineSettings();
  const face = getFaceService();
  const ctx = {};
  const price = () => (face.provider === "mock" ? 0 : REKOGNITION_PRICE.image);

  const reject = async (reason: string, message: string, flag?: Record<string, unknown>) => {
    const id = crypto.randomUUID();
    const key = keys.uploadOriginal(userId, id);
    await getStorage().put(key, photo.buffer, "image/jpeg");
    const [row] = await getDb()
      .insert(uploads)
      .values({
        id,
        userId,
        imageKey: key,
        width: photo.width,
        height: photo.height,
        status: "rejected",
        rejectionReason: reason,
        phash: hash,
        cutoutStatus: "failed",
        expiresAt: new Date(Date.now() + env().RETENTION_TEMP_HOURS * 3600_000),
      })
      .returning();
    if (flag) await getDb().insert(flags).values({ objectType: "upload", objectId: id, userId, reason, source: "auto", details: flag });
    return { upload: row!, accepted: false, message };
  };

  if (await isBlockedImage(hash)) return reject("blocked_image", "This photo can't be used.", { phash: hash });

  const selfie = await loadSelfie(userId);
  const [labels, cmp] = await Promise.all([
    tracked(ctx, { provider: face.provider, model: "moderation", operation: "moderation" }, () => face.moderate(photo.buffer), price),
    tracked(
      ctx,
      { provider: face.provider, model: "compare-faces", operation: "compare_faces" },
      () => face.compareFaces(selfie, photo.buffer),
      price,
    ),
  ]);
  const unsafe = evaluateModeration(labels, {
    tags: [],
    minConfidence: settings.moderationMinConfidence,
    allowSwimwear: true,
    allowKissing: true,
  }).filter((r) => r === "unsafe:nudity" || r === "unsafe:violence" || r === "unsafe:hate");
  if (unsafe.length)
    return reject("unsafe", "This photo can't be used. It looks like it breaks our content rules.", { reasons: unsafe, labels });

  const best = cmp.faces[0];
  if (!best) return reject("no_face", "We couldn't find a face in this photo. Use a clear photo of you.");
  if (best.similarity < settings.uploadMatchThreshold) {
    return reject("no_match", "This photo doesn't match your verified selfie. You can only use photos of yourself.");
  }
  const others = cmp.faces.slice(1).map((f) => f.box);

  const id = crypto.randomUUID();
  const originalKey = keys.uploadOriginal(userId, id);
  const referenceKey = keys.uploadReference(userId, id);
  const reference = others.length ? await pixelateRegions(photo.buffer, others) : photo.buffer;
  await getStorage().put(originalKey, photo.buffer, "image/jpeg");
  await getStorage().put(referenceKey, reference, "image/jpeg");
  const [row] = await getDb()
    .insert(uploads)
    .values({
      id,
      userId,
      imageKey: originalKey,
      referenceKey,
      width: photo.width,
      height: photo.height,
      faceMatchScore: best.similarity,
      faceBox: best.box,
      otherFaceCount: others.length,
      status: "accepted",
      phash: hash,
      cutoutStatus: "pending",
    })
    .returning();
  await dispatch({ name: QUEUES.uploadCutout, data: { uploadId: id } });
  return { upload: row!, accepted: true };
}

/** Region likely to hold the matched person's head and upper body. */
export function personRegion(face: FaceBox): FaceBox {
  const cx = face.left + face.width / 2;
  const left = Math.max(0, cx - face.width * 2.4);
  const right = Math.min(1, cx + face.width * 2.4);
  const top = Math.max(0, face.top - face.height * 0.7);
  const bottom = Math.min(1, face.top + face.height * 8);
  return { left, top, width: right - left, height: bottom - top };
}

/**
 * Spec step 2, done in the background right after upload so generation
 * doesn't wait for it. BiRefNet cuts out the salient subject, not a chosen
 * person, so we crop to the verified user first and then erase any other
 * face that falls inside the crop.
 */
export async function runCutout(uploadId: string): Promise<Upload> {
  const db = getDb();
  const [up] = await db.select().from(uploads).where(eq(uploads.id, uploadId));
  if (!up) throw new NotFoundError("Upload not found");
  if (up.status !== "accepted" || up.cutoutStatus === "ready" || up.deletedAt) return up;
  if (!up.faceBox) throw new Error("Accepted upload has no face box");
  try {
    const original = await getStorage().get(up.imageKey);
    const region = personRegion(up.faceBox);
    const px = {
      left: Math.round(region.left * up.width),
      top: Math.round(region.top * up.height),
      width: Math.max(1, Math.round(region.width * up.width)),
      height: Math.max(1, Math.round(region.height * up.height)),
    };
    px.width = Math.min(px.width, up.width - px.left);
    px.height = Math.min(px.height, up.height - px.top);
    const crop = await sharp(original).extract(px).jpeg({ quality: 95 }).toBuffer();
    const faceInCrop: FaceBox = {
      left: (up.faceBox.left - region.left) / region.width,
      top: (up.faceBox.top - region.top) / region.height,
      width: up.faceBox.width / region.width,
      height: up.faceBox.height / region.height,
    };
    let rgba = await cutoutTracked(crop, { faceBox: faceInCrop }, { uploadId });
    const got = await sharp(rgba).metadata();
    if (got.width !== px.width || got.height !== px.height)
      rgba = await sharp(rgba).resize(px.width, px.height, { fit: "fill" }).png().toBuffer();

    // Erase other people's faces that the segmenter kept (alpha = min(alpha, keep mask)).
    if (up.otherFaceCount > 0) {
      const face = getFaceService();
      const cmp = await face.compareFaces(await loadSelfie(up.userId), original);
      const erase = cmp.faces
        .slice(1)
        .map((f) => ({
          left: (f.box.left - region.left) / region.width,
          top: (f.box.top - region.top) / region.height,
          width: f.box.width / region.width,
          height: f.box.height / region.height,
        }))
        .filter((b) => b.left < 1 && b.top < 1 && b.left + b.width > 0 && b.top + b.height > 0)
        .map((b) => expandBox({ left: Math.max(0, b.left), top: Math.max(0, b.top), width: b.width, height: b.height }, 1.7));
      if (erase.length) {
        const rects = erase
          .map(
            (b) =>
              `<rect x="${b.left * px.width}" y="${b.top * px.height}" width="${b.width * px.width}" height="${b.height * px.height}" fill="#000"/>`,
          )
          .join("");
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${px.width}" height="${px.height}"><rect width="100%" height="100%" fill="#fff"/>${rects}</svg>`;
        const keep = await maskBytes(Buffer.from(svg), px.width, px.height);
        const raw = await sharp(rgba).ensureAlpha().raw().toBuffer();
        for (let i = 0; i < px.width * px.height; i++) raw[i * 4 + 3] = Math.min(raw[i * 4 + 3]!, keep[i] ?? 255);
        rgba = await sharp(raw, { raw: { width: px.width, height: px.height, channels: 4 } })
          .png()
          .toBuffer();
      }
    }

    const bounds = await alphaBounds(rgba);
    if (!bounds || bounds.width * bounds.height < 0.02) throw new Error("Cutout found no person");
    const meta = await sharp(rgba).metadata();
    const trim = {
      left: Math.floor(bounds.left * (meta.width ?? 1)),
      top: Math.floor(bounds.top * (meta.height ?? 1)),
      width: Math.ceil(bounds.width * (meta.width ?? 1)),
      height: Math.ceil(bounds.height * (meta.height ?? 1)),
    };
    trim.width = Math.min(trim.width, (meta.width ?? 1) - trim.left);
    trim.height = Math.min(trim.height, (meta.height ?? 1) - trim.top);
    const cutout = await sharp(rgba).extract(trim).png().toBuffer();
    const cutoutBox: FaceBox = {
      left: (px.left + trim.left) / up.width,
      top: (px.top + trim.top) / up.height,
      width: trim.width / up.width,
      height: trim.height / up.height,
    };
    const cutoutKey = keys.uploadCutout(up.userId, up.id);
    await getStorage().put(cutoutKey, cutout, "image/png");
    const [row] = await db.update(uploads).set({ cutoutKey, cutoutBox, cutoutStatus: "ready" }).where(eq(uploads.id, uploadId)).returning();
    return row!;
  } catch (err) {
    console.error(`[cutout] upload ${uploadId} failed`, err);
    const [row] = await db.update(uploads).set({ cutoutStatus: "failed" }).where(eq(uploads.id, uploadId)).returning();
    return row!;
  }
}

export async function listUploads(userId: string) {
  return getDb()
    .select()
    .from(uploads)
    .where(and(eq(uploads.userId, userId), eq(uploads.status, "accepted"), isNull(uploads.deletedAt)))
    .orderBy(desc(uploads.createdAt));
}

export async function deleteUpload(userId: string, uploadId: string): Promise<void> {
  const [up] = await getDb()
    .select()
    .from(uploads)
    .where(and(eq(uploads.id, uploadId), eq(uploads.userId, userId)));
  if (!up) throw new NotFoundError("Photo not found");
  await getStorage().deletePrefix(keys.uploadPrefix(userId, uploadId));
  await getDb()
    .update(uploads)
    .set({ deletedAt: new Date(), referenceKey: null, cutoutKey: null, faceBox: null, faceMatchScore: null })
    .where(eq(uploads.id, uploadId));
}
