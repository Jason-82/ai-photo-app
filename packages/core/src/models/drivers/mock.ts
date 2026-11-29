import sharp from "sharp";
import { env } from "../../env";
import { drawMockTruth, mulberry32, readMockTruth } from "../../images/markers";
import { keepMaskedPerson, overlaySubjectFromReference, renderMockScene } from "../../images/mock-art";
import { aspectSize } from "../../images/process";
import type { GenerateRequest, GenerateResult, ImageModelDriver, ModelSpec } from "../types";
import { sleep } from "./http";

/**
 * Offline stand-in for an image model. Draws a synthetic scene, puts the user
 * in it (pasted cutout or reference crop), and stamps "truth" cells that the
 * mock checks read, with failure rates from MOCK_* env vars so the scoring,
 * second-batch and partial-result paths all get exercised.
 */
export class MockDriver implements ImageModelDriver {
  readonly name = "mock" as const;

  async generate(spec: ModelSpec, req: GenerateRequest): Promise<GenerateResult> {
    const e = env();
    if (e.MOCK_LATENCY_MS > 0) await sleep(e.MOCK_LATENCY_MS * (0.6 + Math.random() * 0.8), req.signal);
    const { width, height } = req.base
      ? await sharp(req.base.data)
          .metadata()
          .then((m) => ({ width: m.width ?? 1024, height: m.height ?? 1024 }))
      : aspectSize(req.size.aspect, req.size.resolution);
    const images = [];
    for (let i = 0; i < req.count; i++) {
      const seed = (req.seed ?? Math.floor(Math.random() * 1e9)) + i * 7919;
      const rand = mulberry32(seed);
      let companions = req.hints?.companions ?? 0;
      let img: Buffer;
      if (req.mode === "harmonize" && req.base) {
        // A gentle warm grade; leave the truth cells alone.
        const graded = await sharp(req.base.data).modulate({ brightness: 1.02, saturation: 1.04 }).png().toBuffer();
        img = await sharp(graded)
          .composite([
            {
              input: await sharp(req.base.data)
                .extract({
                  left: 0,
                  top: 0,
                  width: Math.min(width, Math.round(width * 0.12)),
                  height: Math.min(height, Math.round(width * 0.04)),
                })
                .png()
                .toBuffer(),
              left: 0,
              top: 0,
            },
          ])
          .png()
          .toBuffer();
        images.push({ data: img, mimeType: "image/png" });
        continue;
      }
      const scene = await renderMockScene({
        width,
        height,
        gradient: req.hints?.gradient ?? ["#7aa7c7", "#e9d8a6"],
        night: req.hints?.night ?? false,
        companions,
        companionPlacement: req.hints?.companionPlacement ?? "beside",
        seed,
        label: `MOCK · ${spec.key} · ${req.mode} · seed ${seed % 100000}`,
      });
      if (req.mode === "exact_background" && req.base && req.mask) {
        img = await keepMaskedPerson(scene, req.base.data, req.mask);
      } else if (req.mode === "refine" && req.base) {
        const prior = await readMockTruth(req.base.data);
        img = await sharp(req.base.data)
          .resize(width, height)
          .modulate({ hue: Math.round(rand() * 20) })
          .png()
          .toBuffer();
        if (prior && prior !== "other_person") companions = prior.companions;
      } else {
        const ref = req.references[0]?.data;
        img = ref ? await overlaySubjectFromReference(scene, ref) : scene;
      }
      img = await drawMockTruth(img, {
        likeness: rand() < e.MOCK_LIKENESS_FAIL_RATE ? 72 + rand() * 16 : 91 + rand() * 8.5,
        clone: rand() < e.MOCK_CLONE_RATE && companions > 0,
        celebrity: rand() < e.MOCK_CELEBRITY_RATE && companions > 0,
        minor: rand() < e.MOCK_MINOR_RATE,
        unsafe: rand() < e.MOCK_UNSAFE_RATE,
        extraPerson: false,
        lowQuality: false,
        companions,
      });
      images.push({ data: img, mimeType: "image/png" });
    }
    return { images, costUsd: 0, providerRequestId: `mock-${Date.now()}` };
  }
}
