import { Trustmark } from "@contentauth/c2pa-node";
import { env, rootPath } from "../env";

/**
 * Optional invisible watermark (Adobe TrustMark, open source) carrying 56 bits
 * of the result id. Unlike C2PA metadata it survives screenshots and most
 * re-encoding, which makes takedown matching and third-party AI detection
 * work on copies found in the wild. Off by default (WATERMARK=trustmark to
 * enable); the models download from Adobe on first use. If anything fails,
 * the image is returned unchanged and C2PA labeling still applies.
 */
let tm: Promise<Trustmark> | undefined;

function instance(): Promise<Trustmark> {
  tm ??= Trustmark.newTrustmark({ variant: "Q", version: "BCH_5", modelPath: rootPath(".data/trustmark") } as never);
  return tm;
}

/** First 14 hex digits of a UUID as a 56-bit bitstring. */
export function resultIdToBits(resultId: string): string {
  const hex = resultId.replace(/-/g, "").slice(0, 14);
  return BigInt(`0x${hex}`).toString(2).padStart(56, "0");
}

export function bitsToResultIdPrefix(bits: string): string | null {
  const clean = bits.replace(/[^01]/g, "").slice(0, 56);
  if (clean.length < 56) return null;
  const hex = BigInt(`0b${clean}`).toString(16).padStart(14, "0");
  // Format as the start of a UUID: 8-4-2
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 14)}`;
}

export async function applyInvisibleWatermark(image: Buffer, resultId: string): Promise<{ data: Buffer; applied: boolean }> {
  if (env().WATERMARK !== "trustmark") return { data: image, applied: false };
  try {
    const marked = await (await instance()).encode(image, 0.95, resultIdToBits(resultId));
    return { data: marked, applied: true };
  } catch (err) {
    console.warn("[watermark] TrustMark encode failed; continuing without it:", (err as Error).message);
    return { data: image, applied: false };
  }
}

export async function readInvisibleWatermark(image: Buffer): Promise<string | null> {
  if (env().WATERMARK !== "trustmark") return null;
  try {
    return bitsToResultIdPrefix(await (await instance()).decode(image));
  } catch {
    return null;
  }
}
