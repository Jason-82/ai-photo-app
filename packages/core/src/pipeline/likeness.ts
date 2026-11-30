import sharp from "sharp";
import { getFaceService } from "../checks";
import type { FaceBox } from "../db/schema";
import { type CallContext, tracked } from "../telemetry";
import { type PipelineSettings, REKOGNITION_PRICE } from "./settings";

/** At most this many of the user's photos join the selfie as face references (the Face Check Spec uses 2 or 3). */
export const MAX_PHOTO_REFERENCES = 3;

const isAccessError = (err: unknown) => (err as Error | undefined)?.name === "RekognitionAccessError";

/**
 * A square about three face-widths wide around the face, so it's the face Rekognition compares
 * (it uses the largest face in a reference) and a small face in a wide shot keeps its pixels.
 * The whole picture when there's no box or the crop would be tiny.
 */
export async function cropAroundFace(image: Buffer, box: FaceBox | null | undefined): Promise<Buffer> {
  if (!box || box.width <= 0 || box.height <= 0) return image;
  const { width = 0, height = 0 } = await sharp(image).metadata();
  if (!width || !height) return image;
  const cx = (box.left + box.width / 2) * width;
  const cy = (box.top + box.height / 2) * height;
  const half = 1.6 * Math.max(box.width * width, box.height * height);
  const left = Math.max(0, Math.floor(cx - half));
  const top = Math.max(0, Math.floor(cy - half));
  const right = Math.min(width, Math.ceil(cx + half));
  const bottom = Math.min(height, Math.ceil(cy + half));
  // Rekognition needs at least 80 px a side.
  if (right - left < 80 || bottom - top < 80) return image;
  return sharp(image)
    .extract({ left, top, width: right - left, height: bottom - top })
    .jpeg({ quality: 92 })
    .toBuffer();
}

/**
 * The user's own photos as face references beside the verified selfie: a candidate's face score
 * is its best match against any of them. For each photo:
 * 1. find the face that matches the selfie (the stored box may come from the simulated check),
 * 2. crop around it,
 * 3. check the crop again as the source, because scoring compares the crop's largest face.
 * A photo only counts if both checks reach the request's pass mark (and at least the upload bar),
 * so a reference can't let through a face it doesn't itself vouch for. A check that fails for any
 * reason but bad AWS keys just leaves that photo out.
 */
export async function verifiedPhotoReferences(
  selfie: Buffer,
  photos: Buffer[],
  settings: Pick<PipelineSettings, "uploadMatchThreshold" | "likenessThreshold">,
  ctx?: CallContext,
): Promise<Buffer[]> {
  const face = getFaceService();
  const price = () => (face.provider === "mock" ? 0 : REKOGNITION_PRICE.image);
  const compare = (source: Buffer, target: Buffer) =>
    tracked(
      ctx,
      { provider: face.provider, model: "compare-faces", operation: "compare_faces" },
      () => face.compareFaces(source, target),
      price,
    );
  const bar = Math.max(settings.uploadMatchThreshold, settings.likenessThreshold);
  const settled = await Promise.allSettled(
    photos.slice(0, MAX_PHOTO_REFERENCES).map(async (photo) => {
      const found = (await compare(selfie, photo)).faces[0];
      if (!found || found.similarity < bar) return null;
      const crop = await cropAroundFace(photo, found.box);
      const back = await compare(crop, selfie);
      const best = back.faces[0];
      return back.sourceFaceFound && best && best.similarity >= bar ? crop : null;
    }),
  );
  const denied = settled.find((s) => s.status === "rejected" && isAccessError(s.reason));
  if (denied) throw (denied as PromiseRejectedResult).reason;
  for (const s of settled) if (s.status === "rejected") console.warn(`[pipeline] skipped a face reference: ${(s.reason as Error)?.name}`);
  return settled.flatMap((s) => (s.status === "fulfilled" && s.value ? [s.value] : []));
}

let accessConfirmed = false;

/**
 * Before the first picture is paid for (once per server process): every Rekognition action the
 * scoring uses must be allowed, or keys missing one would fail each candidate only after its image
 * was made. It sends a blank test image, never the user's photos. Only an access error stops the
 * request; anything else is left for the scoring to meet.
 */
export async function assertFaceChecksAllowed(ctx?: CallContext): Promise<void> {
  const face = getFaceService();
  if (face.provider === "mock" || accessConfirmed) return;
  const blank = await sharp({ create: { width: 160, height: 160, channels: 3, background: "#808080" } })
    .jpeg()
    .toBuffer();
  const price = () => REKOGNITION_PRICE.image;
  const settled = await Promise.allSettled([
    tracked(
      ctx,
      { provider: face.provider, model: "compare-faces", operation: "compare_faces" },
      () => face.compareFaces(blank, blank),
      price,
    ),
    tracked(ctx, { provider: face.provider, model: "detect-faces", operation: "detect_faces" }, () => face.detectFaces(blank), price),
    tracked(ctx, { provider: face.provider, model: "moderation", operation: "moderation" }, () => face.moderate(blank), price),
    tracked(ctx, { provider: face.provider, model: "celebrity", operation: "celebrity" }, () => face.recognizeCelebrities(blank), price),
  ]);
  const denied = settled.find((s) => s.status === "rejected" && isAccessError(s.reason));
  if (denied) throw (denied as PromiseRejectedResult).reason;
  if (settled.every((s) => s.status === "fulfilled")) accessConfirmed = true;
}

/** For tests: forget that access was confirmed. */
export function resetFaceCheckAccessForTests(): void {
  accessConfirmed = false;
}
