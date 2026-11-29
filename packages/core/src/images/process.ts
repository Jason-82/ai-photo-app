import sharp, { type Metadata, type OverlayOptions } from "sharp";
import type { FaceBox } from "../db/schema";
import { UserError } from "../errors";

sharp.cache(false);

export type Aspect = "4:5" | "9:16" | "1:1" | "3:2";
export type Resolution = "1K" | "2K" | "4K";
export const ASPECTS: Aspect[] = ["4:5", "9:16", "1:1", "3:2"];

const LONG_EDGE: Record<Resolution, number> = { "1K": 1024, "2K": 2048, "4K": 4096 };

export function aspectRatio(aspect: Aspect): number {
  const [w, h] = aspect.split(":").map(Number) as [number, number];
  return w / h;
}

/** Pixel size for an aspect at a resolution tier (long edge = 1024/2048/4096), rounded to multiples of 8. */
export function aspectSize(aspect: Aspect, resolution: Resolution): { width: number; height: number } {
  const r = aspectRatio(aspect);
  const long = LONG_EDGE[resolution];
  const round8 = (n: number) => Math.max(8, Math.round(n / 8) * 8);
  return r >= 1 ? { width: long, height: round8(long / r) } : { width: round8(long * r), height: long };
}

export interface NormalizedImage {
  buffer: Buffer;
  width: number;
  height: number;
}

/**
 * Normalize a user photo: apply EXIF rotation, strip all metadata (including
 * GPS), cap the long edge, and re-encode as JPEG.
 */
export async function normalizePhoto(input: Buffer, maxEdge = 2048): Promise<NormalizedImage> {
  let meta: Metadata;
  try {
    meta = await sharp(input, { limitInputPixels: 60_000_000 }).metadata();
  } catch {
    throw new UserError("unsupported_image", "That file isn't an image we can read. Try a JPEG or PNG.");
  }
  if (!meta.width || !meta.height) throw new UserError("unsupported_image", "That file isn't an image we can read.");
  const { data, info } = await sharp(input, { limitInputPixels: 60_000_000 })
    .rotate()
    .resize({ width: maxEdge, height: maxEdge, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer({ resolveWithObject: true });
  if (Math.min(info.width, info.height) < 320) {
    throw new UserError("image_too_small", "That photo is too small. Use one at least 640 pixels across.");
  }
  return { buffer: data, width: info.width, height: info.height };
}

export async function imageSize(buf: Buffer): Promise<{ width: number; height: number }> {
  const m = await sharp(buf).metadata();
  // EXIF-rotated dimensions are irrelevant here: every stored image is already normalized.
  return { width: m.width ?? 0, height: m.height ?? 0 };
}

/** JPEG for third-party checks (Rekognition takes at most 5 MB of bytes). */
export async function forAnalysis(buf: Buffer, maxEdge = 1920, quality = 88): Promise<Buffer> {
  return sharp(buf)
    .resize({ width: maxEdge, height: maxEdge, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality })
    .toBuffer();
}

export async function toJpeg(buf: Buffer, quality = 92): Promise<Buffer> {
  return sharp(buf).flatten({ background: "#ffffff" }).jpeg({ quality, mozjpeg: true }).toBuffer();
}

export async function toPng(buf: Buffer): Promise<Buffer> {
  return sharp(buf).png().toBuffer();
}

/** Cover-crop any image to the exact aspect and pixel size requested. */
export async function fitToAspect(buf: Buffer, aspect: Aspect, resolution: Resolution): Promise<Buffer> {
  const { width, height } = aspectSize(aspect, resolution);
  return sharp(buf).resize({ width, height, fit: "cover", position: "attention" }).png().toBuffer();
}

export async function resizeExact(buf: Buffer, width: number, height: number): Promise<Buffer> {
  return sharp(buf).resize({ width, height, fit: "fill" }).png().toBuffer();
}

export function boxToPixels(box: FaceBox, width: number, height: number) {
  const left = Math.max(0, Math.round(box.left * width));
  const top = Math.max(0, Math.round(box.top * height));
  return {
    left,
    top,
    width: Math.max(1, Math.min(width - left, Math.round(box.width * width))),
    height: Math.max(1, Math.min(height - top, Math.round(box.height * height))),
  };
}

export function expandBox(box: FaceBox, factor: number): FaceBox {
  const cx = box.left + box.width / 2;
  const cy = box.top + box.height / 2;
  const w = box.width * factor;
  const h = box.height * factor;
  const left = Math.max(0, cx - w / 2);
  const top = Math.max(0, cy - h / 2);
  return { left, top, width: Math.min(1 - left, w), height: Math.min(1 - top, h) };
}

export function iou(a: FaceBox, b: FaceBox): number {
  const x1 = Math.max(a.left, b.left);
  const y1 = Math.max(a.top, b.top);
  const x2 = Math.min(a.left + a.width, b.left + b.width);
  const y2 = Math.min(a.top + a.height, b.top + b.height);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a.width * a.height + b.width * b.height - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Pixelate regions (other people's faces) so they are unrecognizable before a
 * photo is ever sent to an image model.
 */
export async function pixelateRegions(buf: Buffer, boxes: FaceBox[], expand = 1.35): Promise<Buffer> {
  if (!boxes.length) return buf;
  const img = sharp(buf);
  const { width = 0, height = 0 } = await img.metadata();
  const overlays: OverlayOptions[] = [];
  for (const b of boxes) {
    const px = boxToPixels(expandBox(b, expand), width, height);
    if (px.width < 2 || px.height < 2) continue;
    const blocks = Math.max(4, Math.round(Math.min(px.width, px.height) / Math.max(6, px.width / 6)));
    const tile = await sharp(buf)
      .extract(px)
      .resize({ width: blocks, height: blocks, fit: "fill" })
      .resize({ width: px.width, height: px.height, fit: "fill", kernel: "nearest" })
      .blur(2)
      .toBuffer();
    overlays.push({ input: tile, left: px.left, top: px.top });
  }
  return sharp(buf).composite(overlays).jpeg({ quality: 90 }).toBuffer();
}
