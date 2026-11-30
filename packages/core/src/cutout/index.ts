import sharp from "sharp";
import type { FaceBox } from "../db/schema";
import { env } from "../env";
import { falHeaders } from "../models/drivers/fal";
import { fetchImage, getJson, postJson, sleep, toDataUri } from "../models/drivers/http";
import { type CallContext, tracked } from "../telemetry";

/**
 * Background removal. Returns an RGBA PNG the same size as the input, alpha
 * = the person. BiRefNet segments the salient subject, not a chosen person,
 * so the caller crops to the verified user first and erases other faces.
 */
export interface CutoutService {
  readonly provider: string;
  cutout(image: Buffer, hint: { faceBox: FaceBox }): Promise<Buffer>;
}

/** A head-and-shoulders silhouette from the face box. Development only. */
class MockCutout implements CutoutService {
  readonly provider = "mock";
  async cutout(image: Buffer, hint: { faceBox: FaceBox }): Promise<Buffer> {
    const { width = 512, height = 512 } = await sharp(image).metadata();
    const f = hint.faceBox;
    const cx = (f.left + f.width / 2) * width;
    const cy = (f.top + f.height / 2) * height;
    const rx = f.width * width * 0.62;
    const ry = f.height * height * 0.68;
    const shoulderY = cy + ry * 1.25;
    const shoulderW = rx * 3.6;
    const mask = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
        <ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="#fff"/>
        <rect x="${cx - rx * 0.45}" y="${cy + ry * 0.6}" width="${rx * 0.9}" height="${ry}" fill="#fff"/>
        <path d="M ${cx - shoulderW / 2} ${height} L ${cx - shoulderW / 2} ${shoulderY + ry * 0.8} Q ${cx - shoulderW / 2} ${shoulderY} ${cx - rx} ${shoulderY} L ${cx + rx} ${shoulderY} Q ${cx + shoulderW / 2} ${shoulderY} ${cx + shoulderW / 2} ${shoulderY + ry * 0.8} L ${cx + shoulderW / 2} ${height} Z" fill="#fff"/>
      </svg>`,
    );
    return sharp(image)
      .ensureAlpha()
      .composite([{ input: mask, blend: "dest-in" }])
      .png()
      .toBuffer();
  }
}

/** Our own BiRefNet worker (services/cutout): POST image bytes, get an RGBA PNG back. */
class HttpCutout implements CutoutService {
  readonly provider = "birefnet-http";
  async cutout(image: Buffer): Promise<Buffer> {
    const res = await fetch(`${env().CUTOUT_HTTP_URL}/cutout`, {
      method: "POST",
      headers: { "content-type": "image/jpeg" },
      body: new Uint8Array(image),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`Cutout service HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return Buffer.from(await res.arrayBuffer());
  }
}

/** A hosted BiRefNet endpoint on fal.ai, with the same privacy headers as image generation. */
class FalCutout implements CutoutService {
  readonly provider = "birefnet-fal";
  async cutout(image: Buffer): Promise<Buffer> {
    const key = env().FAL_KEY;
    if (!key) throw new Error("FAL_KEY is not set");
    const headers = falHeaders(key);
    const submit = await postJson<{ status_url: string; response_url: string; cancel_url?: string }>(
      "fal",
      `https://queue.fal.run/${env().CUTOUT_FAL_ENDPOINT}`,
      {
        image_url: toDataUri(image, "image/jpeg"),
        model: "Portrait",
        output_format: "png",
        refine_foreground: true,
        // Inline result instead of a public CDN file.
        sync_mode: true,
      },
      headers,
    );
    let done = false;
    for (let i = 0; i < 120 && !done; i++) {
      const s = await getJson<{ status: string }>("fal", submit.status_url, headers);
      done = s.status === "COMPLETED";
      if (!done) await sleep(500);
    }
    if (!done) {
      if (submit.cancel_url) void fetch(submit.cancel_url, { method: "PUT", headers }).catch(() => {});
      throw new Error("fal BiRefNet didn't finish within 60 seconds");
    }
    const out = await getJson<{ image?: { url: string } }>("fal", submit.response_url, headers);
    if (!out.image?.url) throw new Error("fal BiRefNet returned no image");
    return (await fetchImage("fal", out.image.url)).data;
  }
}

let instance: CutoutService | undefined;
export function getCutoutService(): CutoutService {
  if (!instance) {
    const d = env().CUTOUT_DRIVER;
    instance = d === "http" ? new HttpCutout() : d === "fal" ? new FalCutout() : new MockCutout();
  }
  return instance;
}

export async function cutoutTracked(image: Buffer, hint: { faceBox: FaceBox }, ctx?: CallContext): Promise<Buffer> {
  const svc = getCutoutService();
  return tracked(ctx, { provider: svc.provider, model: "birefnet", operation: "cutout" }, () => svc.cutout(image, hint));
}
