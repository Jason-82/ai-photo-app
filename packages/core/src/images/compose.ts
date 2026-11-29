import sharp from "sharp";
import type { FaceBox } from "../db/schema";

export type Rect = { left: number; top: number; width: number; height: number };
export type SubjectPlacement = "center" | "left" | "right";

/**
 * Where the user's cutout goes on the new canvas for "Keep me exact".
 * The person stays the clear subject: their cutout fills ~62% of the canvas
 * height (less when it would get too wide), and a cutout that reached the
 * bottom of the original photo is anchored to the bottom of the canvas so the
 * person never appears to float.
 */
export function placeCutout(
  canvas: { width: number; height: number },
  cutout: { width: number; height: number },
  opts: { touchesBottom: boolean; placement?: SubjectPlacement; heightFraction?: number },
): Rect {
  const targetH = canvas.height * (opts.heightFraction ?? 0.62);
  let scale = targetH / cutout.height;
  if (cutout.width * scale > canvas.width * 0.7) scale = (canvas.width * 0.7) / cutout.width;
  const width = Math.round(cutout.width * scale);
  const height = Math.round(cutout.height * scale);
  const cx = opts.placement === "left" ? canvas.width * 0.36 : opts.placement === "right" ? canvas.width * 0.64 : canvas.width / 2;
  const left = Math.round(Math.min(Math.max(0, cx - width / 2), canvas.width - width));
  const top = opts.touchesBottom ? canvas.height - height : Math.round(canvas.height * 0.92 - height);
  return { left, top: Math.max(0, top), width, height };
}

/** Put the RGBA cutout on a neutral canvas; returns the canvas PNG. */
export async function composeOnCanvas(
  cutoutPng: Buffer,
  rect: Rect,
  canvas: { width: number; height: number },
  background = "#8a8f96",
): Promise<Buffer> {
  const scaled = await sharp(cutoutPng).resize(rect.width, rect.height, { fit: "fill" }).png().toBuffer();
  return sharp({ create: { width: canvas.width, height: canvas.height, channels: 4, background } })
    .composite([{ input: scaled, left: rect.left, top: rect.top }])
    .png()
    .toBuffer();
}

/**
 * Raw RGBA pixels of the cutout scaled into the placement rect. Sharp applies
 * some operations in a fixed internal order (alpha ops among them), so the
 * alpha handling below works on raw buffers where the order is explicit.
 */
async function scaledCutoutRgba(cutoutPng: Buffer, rect: Rect): Promise<Buffer> {
  return sharp(cutoutPng).resize(rect.width, rect.height, { fit: "fill" }).ensureAlpha().raw().toBuffer();
}

/**
 * Edit mask for mask-capable models: single channel, white = generate here,
 * black = keep (the person).
 */
export async function editMask(cutoutPng: Buffer, rect: Rect, canvas: { width: number; height: number }): Promise<Buffer> {
  const rgba = await scaledCutoutRgba(cutoutPng, rect);
  const mask = Buffer.alloc(canvas.width * canvas.height, 255);
  for (let y = 0; y < rect.height; y++) {
    const cy = rect.top + y;
    if (cy < 0 || cy >= canvas.height) continue;
    for (let x = 0; x < rect.width; x++) {
      const cx = rect.left + x;
      if (cx < 0 || cx >= canvas.width) continue;
      if ((rgba[(y * rect.width + x) * 4 + 3] ?? 0) >= 128) mask[cy * canvas.width + cx] = 0;
    }
  }
  return sharp(mask, { raw: { width: canvas.width, height: canvas.height, channels: 1 } })
    .toColourspace("b-w")
    .png()
    .toBuffer();
}

/** Any mask image as exactly width*height single-channel bytes (white = editable). */
export async function maskBytes(mask: Buffer, width: number, height: number): Promise<Buffer> {
  const { data, info } = await sharp(mask).resize(width, height, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
  if (info.channels === 1) return data;
  const out = Buffer.alloc(width * height);
  for (let i = 0; i < out.length; i++) out[i] = data[i * info.channels] ?? 0;
  return out;
}

/**
 * Paste the user's original pixels back over a generated image, so in "Keep
 * me exact" the person is pixel-for-pixel the original. The alpha edge is
 * feathered by a couple of pixels to avoid a hard cut line.
 */
export async function pasteBack(generatedPng: Buffer, cutoutPng: Buffer, rect: Rect, featherPx = 1.5): Promise<Buffer> {
  const { width = 0, height = 0 } = await sharp(generatedPng).metadata();
  const rgba = await scaledCutoutRgba(cutoutPng, rect);
  const n = rect.width * rect.height;
  const alpha = Buffer.alloc(n);
  for (let i = 0; i < n; i++) alpha[i] = rgba[i * 4 + 3] ?? 0;
  const soft = await sharp(alpha, { raw: { width: rect.width, height: rect.height, channels: 1 } })
    .blur(Math.max(0.3, featherPx))
    .raw()
    .toBuffer();
  // Feathering may only shrink the person's alpha, never spread it into the background.
  for (let i = 0; i < n; i++) rgba[i * 4 + 3] = Math.min(alpha[i]!, soft[i] ?? 0);
  const layer = await sharp(rgba, { raw: { width: rect.width, height: rect.height, channels: 4 } })
    .png()
    .toBuffer();
  return sharp(generatedPng)
    .resize(width, height)
    .composite([{ input: layer, left: rect.left, top: rect.top }])
    .png()
    .toBuffer();
}

/* ---------------------- local light/color matching ---------------------- */

function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}
function linearToSrgb(v: number): number {
  const c = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(c * 255)));
}
function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const R = srgbToLinear(r);
  const G = srgbToLinear(g);
  const B = srgbToLinear(b);
  const x = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
  const y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  const z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
function labToRgb(L: number, a: number, bb: number): [number, number, number] {
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - bb / 200;
  const inv = (t: number) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
  const x = inv(fx) * 0.95047;
  const y = inv(fy);
  const z = inv(fz) * 1.08883;
  const R = 3.2406 * x - 1.5372 * y - 0.4986 * z;
  const G = -0.9689 * x + 1.8758 * y + 0.0415 * z;
  const B = 0.0557 * x - 0.204 * y + 1.057 * z;
  return [linearToSrgb(R), linearToSrgb(G), linearToSrgb(B)];
}

type Stats = { mean: [number, number, number]; std: [number, number, number] };

function labStats(data: Buffer, channels: number, include: (i: number) => boolean, step = 3): Stats {
  const sum = [0, 0, 0];
  const sq = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < data.length; i += channels * step) {
    if (!include(i)) continue;
    const lab = rgbToLab(data[i]!, data[i + 1]!, data[i + 2]!);
    for (let k = 0; k < 3; k++) {
      sum[k]! += lab[k]!;
      sq[k]! += lab[k]! * lab[k]!;
    }
    n++;
  }
  n = Math.max(1, n);
  const mean = sum.map((s) => s / n) as [number, number, number];
  const std = sq.map((s, k) => Math.sqrt(Math.max(1e-6, s / n - mean[k]! * mean[k]!))) as [number, number, number];
  return { mean, std };
}

/**
 * A light, local stand-in for the model harmonization pass: shift the
 * cutout's color statistics part of the way toward the new scene's (Reinhard
 * transfer in Lab). Geometry, and therefore the face, is untouched.
 */
export async function colorMatchCutout(cutoutPng: Buffer, scenePng: Buffer, strength = 0.35): Promise<Buffer> {
  const cut = await sharp(cutoutPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const scene = await sharp(scenePng).removeAlpha().resize(256, 256, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
  const src = labStats(cut.data, 4, (i) => (cut.data[i + 3] ?? 0) > 128);
  const ref = labStats(scene.data, 3, () => true, 1);
  const out = Buffer.from(cut.data);
  for (let i = 0; i < out.length; i += 4) {
    if ((out[i + 3] ?? 0) === 0) continue;
    const lab = rgbToLab(out[i]!, out[i + 1]!, out[i + 2]!);
    for (let k = 0; k < 3; k++) {
      // Lightness moves less than color so faces don't wash out.
      const s = k === 0 ? strength * 0.5 : strength;
      const target = (lab[k]! - src.mean[k]!) * (ref.std[k]! / src.std[k]!) + ref.mean[k]!;
      lab[k] = lab[k]! + (target - lab[k]!) * s;
    }
    const [r, g, b] = labToRgb(lab[0], lab[1], lab[2]);
    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
  }
  return sharp(out, { raw: { width: cut.info.width, height: cut.info.height, channels: 4 } })
    .png()
    .toBuffer();
}

/** Bounding box of the opaque area of an RGBA image, as fractions. */
export async function alphaBounds(png: Buffer): Promise<FaceBox | null> {
  const { data, info } = await sharp(png).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
  let minX = info.width;
  let minY = info.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      if ((data[y * info.width + x] ?? 0) > 24) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return {
    left: minX / info.width,
    top: minY / info.height,
    width: (maxX - minX + 1) / info.width,
    height: (maxY - minY + 1) / info.height,
  };
}

/**
 * After the model harmonization pass relights the person, put the original
 * face back: same pixels and geometry, with its color shifted toward the
 * relit face so the neckline doesn't show a seam. The face region comes from
 * the upload's face box, mapped into the cutout.
 */
export async function pasteBackFace(harmonizedPng: Buffer, cutoutPng: Buffer, rect: Rect, faceInCutout: FaceBox): Promise<Buffer> {
  const grow = 1.3;
  const cx = faceInCutout.left + faceInCutout.width / 2;
  const cy = faceInCutout.top + faceInCutout.height / 2;
  const fw = Math.min(1, faceInCutout.width * grow);
  const fh = Math.min(1, faceInCutout.height * grow);
  const region = {
    left: Math.max(0, Math.round((cx - fw / 2) * rect.width)),
    top: Math.max(0, Math.round((cy - fh / 2) * rect.height)),
    width: Math.max(2, Math.round(fw * rect.width)),
    height: Math.max(2, Math.round(fh * rect.height)),
  };
  region.width = Math.min(region.width, rect.width - region.left);
  region.height = Math.min(region.height, rect.height - region.top);
  const scaled = await sharp(cutoutPng).resize(rect.width, rect.height, { fit: "fill" }).ensureAlpha().png().toBuffer();
  const originalFace = await sharp(scaled).extract(region).png().toBuffer();
  const canvasRegion = { left: rect.left + region.left, top: rect.top + region.top, width: region.width, height: region.height };
  const relitFace = await sharp(harmonizedPng).extract(canvasRegion).png().toBuffer();
  const matched = await colorMatchCutout(originalFace, relitFace, 0.6);
  // Feathered ellipse so only the face proper is replaced.
  const ellipse = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${region.width}" height="${region.height}"><defs><radialGradient id="g"><stop offset="0.7" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs><ellipse cx="${region.width / 2}" cy="${region.height / 2}" rx="${region.width / 2}" ry="${region.height / 2}" fill="url(#g)"/></svg>`,
  );
  const faceLayer = await sharp(matched)
    .composite([{ input: ellipse, blend: "dest-in" }])
    .png()
    .toBuffer();
  return sharp(harmonizedPng)
    .composite([{ input: faceLayer, left: canvasRegion.left, top: canvasRegion.top }])
    .png()
    .toBuffer();
}
