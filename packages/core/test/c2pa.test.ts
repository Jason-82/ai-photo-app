import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { addVisibleMark } from "../src/images/mark";
import { labelImage, readLabel } from "../src/labeler/c2pa";
import { portrait } from "./fixtures";

describe("C2PA labeling", () => {
  it("signs a JPEG with AI Content Credentials that read back and validate", async () => {
    const jpeg = await sharp(await portrait())
      .jpeg()
      .toBuffer();
    const { data, manifestLabel } = await labelImage({
      image: jpeg,
      mimeType: "image/jpeg",
      resultRef: "res_test_123",
      mode: "reimagine",
      modelLabel: "mock",
    });
    expect(manifestLabel).toBeTruthy();
    const report = await readLabel(data, "image/jpeg");
    expect(report.present).toBe(true);
    expect(report.resultRef).toBe("res_test_123");
    expect(report.aiGenerated).toBe(true);
    expect(report.errors).toEqual([]);
    // Dev certificates are deliberately not on the C2PA trust list.
    expect(report.trusted).toBe(false);
    // Still a normal JPEG.
    expect((await sharp(data).metadata()).format).toBe("jpeg");
  });

  it("labels composites and marked files, and reports unlabeled files", async () => {
    const marked = await addVisibleMark(await portrait(), "Elsewhere");
    const { data } = await labelImage({
      image: marked,
      mimeType: "image/jpeg",
      resultRef: "r2",
      mode: "exact",
      modelLabel: "mock",
      visibleMark: true,
    });
    const report = await readLabel(data);
    expect(report.present && report.aiGenerated).toBe(true);
    expect(report.errors).toEqual([]);
    // Stripping metadata (what a screenshot or re-save does) removes the label.
    const stripped = await sharp(data).jpeg().toBuffer();
    expect((await readLabel(stripped)).present).toBe(false);
  });
});
