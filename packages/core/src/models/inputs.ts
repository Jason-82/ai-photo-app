import sharp from "sharp";
import type { GenerateRequest, ImageInput, ModelSpec } from "./types";

/** An input image with its pixel size read from the file. */
async function sized(img: ImageInput): Promise<ImageInput & { width: number; height: number }> {
  if (img.width && img.height) return img as ImageInput & { width: number; height: number };
  const m = await sharp(img.data).metadata();
  return { ...img, width: m.width ?? 0, height: m.height ?? 0 };
}

async function scaled(img: ImageInput & { width: number; height: number }, factor: number): Promise<ImageInput> {
  const width = Math.max(1, Math.floor(img.width * factor));
  const height = Math.max(1, Math.floor(img.height * factor));
  const out = sharp(img.data).resize(width, height, { fit: "fill" });
  const data = img.mimeType === "image/png" ? await out.png().toBuffer() : await out.jpeg({ quality: 90 }).toBuffer();
  return { ...img, data, width, height };
}

/**
 * The images a model is actually sent: at most maxInputImages (base first, then references), each with its
 * size, and all scaled down together when the model caps the total input pixels (FLUX.2 [pro]: 9 MP).
 */
export async function fitInputs(spec: ModelSpec, req: GenerateRequest): Promise<GenerateRequest> {
  const room = Math.max(0, spec.maxInputImages - (req.base ? 1 : 0));
  const base = req.base ? await sized(req.base) : undefined;
  const references = await Promise.all(req.references.slice(0, room).map(sized));
  const all = [...(base ? [base] : []), ...references];
  const total = all.reduce((s, i) => s + i.width * i.height, 0);
  if (!spec.maxInputPixels || total <= spec.maxInputPixels) return { ...req, base, references };
  // A little under the cap, so rounding in the provider's own count can't tip it over.
  const factor = Math.sqrt((spec.maxInputPixels * 0.97) / total);
  return {
    ...req,
    base: base ? await scaled(base, factor) : undefined,
    references: await Promise.all(references.map((r) => scaled(r, factor))),
  };
}
