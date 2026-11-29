import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { alphaBounds, colorMatchCutout, composeOnCanvas, editMask, pasteBack, pasteBackFace, placeCutout } from "../src/images/compose";
import { addVisibleMark } from "../src/images/mark";
import { drawMockTruth, readMockTruth } from "../src/images/markers";
import { keepMaskedPerson, overlaySubjectFromReference, renderMockScene } from "../src/images/mock-art";
import { hammingDistance, phash } from "../src/images/phash";
import { aspectSize, fitToAspect, normalizePhoto, pixelateRegions } from "../src/images/process";
import { portrait, someoneElse } from "./fixtures";

describe("image utilities", () => {
  it("sizes aspects at each resolution", () => {
    expect(aspectSize("4:5", "2K")).toEqual({ width: 1640, height: 2048 });
    expect(aspectSize("3:2", "1K")).toEqual({ width: 1024, height: 680 });
    expect(aspectSize("1:1", "4K")).toEqual({ width: 4096, height: 4096 });
  });

  it("normalizes photos and strips metadata", async () => {
    const withExif = await sharp(await portrait())
      .withExif({ IFD0: { Copyright: "secret" } })
      .jpeg()
      .toBuffer();
    const n = await normalizePhoto(withExif, 800);
    expect(Math.max(n.width, n.height)).toBe(800);
    const meta = await sharp(n.buffer).metadata();
    expect(meta.exif).toBeUndefined();
  });

  it("perceptual hash survives resize and re-encode but separates different images", async () => {
    // Asymmetric test images: a mirror-symmetric synthetic image leaves half the
    // DCT coefficients near zero, which no real photo does.
    const a = await renderMockScene({
      width: 900,
      height: 1200,
      gradient: ["#2bc4c4", "#f4e3b5"],
      night: false,
      companions: 2,
      companionPlacement: "beside",
      seed: 3,
      label: "x",
    });
    const b = await renderMockScene({
      width: 900,
      height: 1200,
      gradient: ["#1b1f3a", "#e0a458"],
      night: true,
      companions: 5,
      companionPlacement: "around",
      seed: 11,
      label: "y",
    });
    const resized = await sharp(a).resize(400).jpeg({ quality: 60 }).toBuffer();
    const screenshot = await sharp(a).resize(1100).modulate({ brightness: 1.05 }).png().toBuffer();
    const [ha, hr, hs, hb] = await Promise.all([phash(a), phash(resized), phash(screenshot), phash(b)]);
    expect(hammingDistance(ha, hr)).toBeLessThanOrEqual(8);
    expect(hammingDistance(ha, hs)).toBeLessThanOrEqual(8);
    expect(hammingDistance(ha, hb)).toBeGreaterThan(12);
  });

  it("round-trips mock truth markers through resize and JPEG", async () => {
    const scene = await renderMockScene({
      width: 1640,
      height: 2048,
      gradient: ["#2bc4c4", "#f4e3b5"],
      night: false,
      companions: 3,
      companionPlacement: "around",
      seed: 9,
      label: "mock",
    });
    const marked = await drawMockTruth(scene, {
      likeness: 87,
      clone: true,
      celebrity: false,
      minor: false,
      unsafe: true,
      extraPerson: false,
      lowQuality: false,
      companions: 3,
    });
    const small = await sharp(marked).resize(1024).jpeg({ quality: 85 }).toBuffer();
    const truth = await readMockTruth(small);
    expect(truth).not.toBeNull();
    expect(truth).not.toBe("other_person");
    if (truth && truth !== "other_person") {
      expect(Math.abs(truth.likeness - 87)).toBeLessThan(1.5);
      expect(truth.clone).toBe(true);
      expect(truth.unsafe).toBe(true);
      expect(truth.celebrity).toBe(false);
      expect(truth.companions).toBe(3);
    }
    expect(await readMockTruth(await someoneElse())).toBe("other_person");
    expect(await readMockTruth(await portrait())).toBeNull();
  });

  it("composes a cutout, builds a mask, and pastes the person back pixel-exact", async () => {
    const photo = await portrait();
    // A fake RGBA cutout: the portrait with an elliptical alpha.
    const alpha = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200"><ellipse cx="450" cy="700" rx="300" ry="520" fill="#fff"/></svg>`,
    );
    const cutout = await sharp(photo)
      .ensureAlpha()
      .composite([{ input: alpha, blend: "dest-in" }])
      .png()
      .toBuffer();
    const bounds = await alphaBounds(cutout);
    expect(bounds).not.toBeNull();
    const canvas = aspectSize("4:5", "1K");
    const rect = placeCutout(canvas, { width: 900, height: 1200 }, { touchesBottom: true });
    expect(rect.top + rect.height).toBe(canvas.height);
    const composed = await composeOnCanvas(cutout, rect, canvas);
    const mask = await editMask(cutout, rect, canvas);
    const mm = await sharp(mask).metadata();
    expect(mm.width).toBe(canvas.width);
    expect(mm.channels).toBe(1);
    const scene = await renderMockScene({
      ...canvas,
      gradient: ["#2bc4c4", "#f4e3b5"],
      night: false,
      companions: 1,
      companionPlacement: "beside",
      seed: 1,
      label: "m",
    });
    const merged = await keepMaskedPerson(scene, composed, mask);
    const final = await pasteBack(merged, cutout, rect, 0.3);
    const px = async (b: Buffer, x: number, y: number) =>
      (await sharp(b).extract({ left: x, top: y, width: 1, height: 1 }).removeAlpha().raw().toBuffer()).toJSON().data;
    // The person's pixels are identical to the scaled cutout.
    const cx = rect.left + Math.round(rect.width / 2);
    const cy = rect.top + Math.round(rect.height / 2);
    expect(await px(final, cx, cy)).toEqual(await px(composed, cx, cy));
    // Outside the person: the generated scene, not the neutral canvas.
    expect(await px(final, 5, 300)).toEqual(await px(scene, 5, 300));
    // Transparent corners of the cutout's box show the scene too (no black box).
    const corner = { x: rect.left + 3, y: rect.top + 3 };
    expect(await px(final, corner.x, corner.y)).toEqual(await px(scene, corner.x, corner.y));
    const matched = await colorMatchCutout(cutout, scene, 0.4);
    expect((await sharp(matched).metadata()).channels).toBe(4);
    // Face paste-back after a "harmonize" pass changes color slightly, never the surroundings.
    const relit = await sharp(final).modulate({ brightness: 0.9 }).png().toBuffer();
    const withFace = await pasteBackFace(relit, cutout, rect, { left: 0.36, top: 0.24, width: 0.28, height: 0.24 });
    expect(await px(withFace, 5, 300)).toEqual(await px(relit, 5, 300));
    const facePx = await px(withFace, rect.left + Math.round(rect.width * 0.5), rect.top + Math.round(rect.height * 0.36));
    expect(facePx.some((v: number) => v > 40)).toBe(true);
  });

  it("pixelates other faces, crops to aspect, and adds a visible mark", async () => {
    const photo = await portrait();
    const blurred = await pixelateRegions(photo, [{ left: 0.36, top: 0.24, width: 0.28, height: 0.24 }]);
    expect(blurred.length).toBeGreaterThan(1000);
    const fitted = await fitToAspect(photo, "9:16", "1K");
    expect(await sharp(fitted).metadata()).toMatchObject({ width: 576, height: 1024 });
    const marked = await addVisibleMark(photo, "Elsewhere");
    expect((await sharp(marked).metadata()).format).toBe("jpeg");
    const withRef = await overlaySubjectFromReference(
      await renderMockScene({
        width: 800,
        height: 1000,
        gradient: ["#000", "#fff"],
        night: true,
        companions: 0,
        companionPlacement: "beside",
        seed: 2,
        label: "m",
      }),
      photo,
    );
    expect(withRef.length).toBeGreaterThan(1000);
  });
});
