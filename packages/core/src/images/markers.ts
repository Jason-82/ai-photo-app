import sharp from "sharp";

/**
 * Mock-driver plumbing (development and tests only).
 *
 * The mock image model can't produce a real face, so it paints a few flat
 * color cells in the top-left corner that tell the mock face/moderation/judge
 * services what to "find" in the image: how close the likeness is, whether a
 * companion is a clone or a celebrity look-alike, and so on. Positions are
 * fractions of the image width, so the cells survive resizing and JPEG.
 * Real photos have no sentinel cell and are treated as an ordinary face.
 */

export type MockTruth = {
  likeness: number; // 60-100
  clone: boolean;
  celebrity: boolean;
  minor: boolean;
  unsafe: boolean;
  extraPerson: boolean;
  lowQuality: boolean;
  companions: number; // 0-6
};

const SENTINEL: [number, number, number] = [0, 255, 255];
const OTHER_PERSON: [number, number, number] = [255, 0, 255];

function cellRect(i: number, width: number) {
  const size = Math.max(10, Math.round(width * 0.018));
  const gap = Math.round(size * 0.35);
  return { left: Math.round(width * 0.01) + i * (size + gap), top: Math.round(width * 0.01), size };
}

function cellSvg(colors: [number, number, number][], width: number, height: number): Buffer {
  const rects = colors
    .map((c, i) => {
      const r = cellRect(i, width);
      return `<rect x="${r.left}" y="${r.top}" width="${r.size}" height="${r.size}" fill="rgb(${c.join(",")})"/>`;
    })
    .join("");
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${rects}</svg>`);
}

export async function drawMockTruth(img: Buffer, t: MockTruth): Promise<Buffer> {
  const { width = 1024, height = 1024 } = await sharp(img).metadata();
  const g = Math.round(((Math.max(60, Math.min(100, t.likeness)) - 60) / 40) * 255);
  const bit = (b: boolean) => (b ? 255 : 0);
  const colors: [number, number, number][] = [
    SENTINEL,
    [g, g, g],
    [bit(t.clone), bit(t.celebrity), bit(t.minor)],
    [bit(t.unsafe), bit(t.extraPerson), bit(t.lowQuality)],
    [t.companions * 36, t.companions * 36, t.companions * 36],
  ];
  return sharp(img)
    .composite([{ input: cellSvg(colors, width, height), left: 0, top: 0 }])
    .png()
    .toBuffer();
}

/** Marks a test photo as showing someone other than the verified user. */
export async function drawOtherPersonMarker(img: Buffer): Promise<Buffer> {
  const { width = 1024, height = 1024 } = await sharp(img).metadata();
  return sharp(img)
    .composite([{ input: cellSvg([OTHER_PERSON], width, height), left: 0, top: 0 }])
    .jpeg({ quality: 92 })
    .toBuffer();
}

async function sampleCells(img: Buffer, count: number): Promise<[number, number, number][]> {
  const { data, info } = await sharp(img).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const out: [number, number, number][] = [];
  for (let i = 0; i < count; i++) {
    const r = cellRect(i, info.width);
    const pad = Math.round(r.size * 0.3);
    const sum = [0, 0, 0];
    let n = 0;
    for (let y = r.top + pad; y < r.top + r.size - pad; y++) {
      for (let x = r.left + pad; x < r.left + r.size - pad; x++) {
        if (x >= info.width || y >= info.height) continue;
        const o = (y * info.width + x) * info.channels;
        sum[0]! += data[o]!;
        sum[1]! += data[o + 1]!;
        sum[2]! += data[o + 2]!;
        n++;
      }
    }
    n = Math.max(1, n);
    out.push([sum[0]! / n, sum[1]! / n, sum[2]! / n]);
  }
  return out;
}

const near = (c: [number, number, number], t: [number, number, number], tol = 40) =>
  Math.abs(c[0] - t[0]) < tol && Math.abs(c[1] - t[1]) < tol && Math.abs(c[2] - t[2]) < tol;

export async function readMockTruth(img: Buffer): Promise<MockTruth | "other_person" | null> {
  const cells = await sampleCells(img, 5);
  if (near(cells[0]!, OTHER_PERSON)) return "other_person";
  if (!near(cells[0]!, SENTINEL)) return null;
  const on = (v: number) => v > 128;
  const [, l, f1, f2, c] = cells as [
    unknown,
    [number, number, number],
    [number, number, number],
    [number, number, number],
    [number, number, number],
  ];
  return {
    likeness: 60 + (l[0] / 255) * 40,
    clone: on(f1[0]),
    celebrity: on(f1[1]),
    minor: on(f1[2]),
    unsafe: on(f2[0]),
    extraPerson: on(f2[1]),
    lowQuality: on(f2[2]),
    companions: Math.round(c[0] / 36),
  };
}

/** Deterministic PRNG so mock runs are reproducible from the candidate seed. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
