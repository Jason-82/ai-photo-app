import sharp from "sharp";
import { readLabel } from "./labeler/c2pa";

/** Run the native image and Content Credentials libraries on a tiny image, to prove they load on this host. */
export async function checkNativeLibraries(): Promise<void> {
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#000" } })
    .png()
    .toBuffer();
  const label = await readLabel(png, "image/png");
  if (label.present) throw new Error("A blank test image unexpectedly carried Content Credentials");
}
