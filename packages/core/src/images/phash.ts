import sharp from "sharp";

const N = 32;
const COS: number[][] = Array.from({ length: N }, (_, k) =>
  Array.from({ length: N }, (_, n) => Math.cos(((2 * n + 1) * k * Math.PI) / (2 * N))),
);

/**
 * 64-bit perceptual hash (DCT-based pHash) as 16 hex characters. Survives
 * resizing, re-encoding, metadata stripping and mild color changes, so it can
 * match a screenshot or re-saved copy of a removed image. A SHA-256 would not.
 */
export async function phash(buf: Buffer): Promise<string> {
  // Two-stage downscale with a light blur: JPEG shrink-on-load and resampling
  // differences otherwise flip bits between copies of the same picture.
  const mid = await sharp(buf, { failOn: "none" })
    .flatten({ background: "#ffffff" })
    .resize(256, 256, { fit: "fill" })
    .blur(1.2)
    .png()
    .toBuffer();
  const { data } = await sharp(mid).grayscale().resize(N, N, { fit: "fill", kernel: "cubic" }).raw().toBuffer({ resolveWithObject: true });
  const px = Array.from({ length: N }, (_, y) => Array.from({ length: N }, (_, x) => data[y * N + x] ?? 0));
  // 2D DCT-II, keeping only the 8x8 low-frequency block.
  const coeffs: number[] = [];
  for (let u = 0; u < 8; u++) {
    for (let v = 0; v < 8; v++) {
      let sum = 0;
      for (let y = 0; y < N; y++) {
        const cu = COS[u]![y]!;
        const row = px[y]!;
        for (let x = 0; x < N; x++) sum += cu * COS[v]![x]! * row[x]!;
      }
      coeffs.push(sum);
    }
  }
  const ac = coeffs.slice(1);
  const median = [...ac].sort((a, b) => a - b)[Math.floor(ac.length / 2)]!;
  let bits = 0n;
  for (let i = 0; i < 64; i++) bits = (bits << 1n) | (coeffs[i]! > median ? 1n : 0n);
  return bits.toString(16).padStart(16, "0");
}

export function hammingDistance(a: string, b: string): number {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let count = 0;
  while (x) {
    count += Number(x & 1n);
    x >>= 1n;
  }
  return count;
}

/** Hashes within this distance are treated as the same picture. */
export const SAME_IMAGE_MAX_DISTANCE = 10;

export function isSameImage(a: string, b: string, max = SAME_IMAGE_MAX_DISTANCE): boolean {
  return hammingDistance(a, b) <= max;
}
