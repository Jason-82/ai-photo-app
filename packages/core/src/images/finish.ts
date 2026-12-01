import sharp from "sharp";

/** A small seeded random generator, so a picture's grain comes out the same if it is made again. */
function seeded(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Grain strength in 8-bit levels at mid-tones: visible up close, gentle at a glance. */
const GRAIN = 9;
/** Film's lifted blacks and softened whites. */
const BLACK = 10;
const WHITE = 248;

/**
 * The finish a request asks for, applied to every picture before it is checked and shown: black and white
 * (so the whole picture is, including a Keep me exact cutout) and a film grain with film's softer tones.
 * Grain is luminance only, in clumps of about 2 pixels, strongest in the mid-tones, as film grain is.
 */
export async function finishPhoto(img: Buffer, opts: { grain: boolean; mono: boolean; seed?: number }): Promise<Buffer> {
  if (!opts.grain && !opts.mono) return img;
  let base = sharp(img).removeAlpha();
  if (opts.mono) base = base.grayscale().toColourspace("srgb");
  if (!opts.grain) return base.png().toBuffer();

  const { data, info } = await base.raw().toBuffer({ resolveWithObject: true });
  const channels = info.channels;
  // Noise at half size, enlarged smoothly: grain in soft clumps rather than single-pixel static.
  const gw = Math.ceil(info.width / 2);
  const gh = Math.ceil(info.height / 2);
  const random = seeded(opts.seed ?? 1);
  const noise = Buffer.alloc(gw * gh);
  for (let i = 0; i < noise.length; i++) {
    // The sum of four uniform values is close to a bell curve around 2.
    const n = random() + random() + random() + random() - 2;
    noise[i] = Math.max(0, Math.min(255, Math.round(128 + n * 110)));
  }
  const grain = await sharp(noise, { raw: { width: gw, height: gh, channels: 1 } })
    .resize(info.width, info.height, { kernel: "cubic" })
    .raw()
    .toBuffer();

  const out = Buffer.alloc(data.length);
  const scale = (WHITE - BLACK) / 255;
  for (let p = 0, g = 0; p < data.length; p += channels, g++) {
    const r = data[p]!;
    const gr = data[p + 1] ?? r;
    const b = data[p + 2] ?? r;
    const lum = (0.299 * r + 0.587 * gr + 0.114 * b) / 255;
    // Most grain in the mid-tones, a little in the shadows and highlights.
    const weight = 0.35 + 0.65 * 4 * lum * (1 - lum);
    const delta = ((grain[g]! - 128) / 128) * GRAIN * weight;
    for (let c = 0; c < Math.min(channels, 3); c++) {
      const v = BLACK + data[p + c]! * scale + delta;
      out[p + c] = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
    }
    for (let c = 3; c < channels; c++) out[p + c] = data[p + c]!;
  }
  return sharp(out, { raw: { width: info.width, height: info.height, channels } })
    .png()
    .toBuffer();
}
