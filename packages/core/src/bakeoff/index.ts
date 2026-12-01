import { randomBytes, randomInt } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import sharp from "sharp";
import { getFaceService } from "../checks";
import { buildPrompt, defaultPose, pictureLines } from "../content/prompt-template";
import { cutoutTracked } from "../cutout";
import { getDb } from "../db/client";
import {
  type BakeoffRunConfig,
  bakeoffImages,
  bakeoffPhotos,
  bakeoffRaters,
  bakeoffRatings,
  bakeoffRuns,
  bakeoffVolunteers,
  modelCalls,
  presets,
  type RequestMode,
} from "../db/schema";
import { env } from "../env";
import { NotFoundError, UserError } from "../errors";
import { alphaBounds, colorMatchCutout, composeOnCanvas, editMask, pasteBack, placeCutout } from "../images/compose";
import { aspectSize, fitToAspect, normalizePhoto, pixelateRegions } from "../images/process";
import { generateImages } from "../models/adapter";
import { getModel } from "../models/catalog";
import { estimateCost } from "../models/types";
import { verifiedPhotoReferences } from "../pipeline/likeness";
import { scoreCandidate } from "../pipeline/score";
import { pipelineSettings, REKOGNITION_PRICE } from "../pipeline/settings";
import { personRegion } from "../pipeline/uploads";
import { getStorage, keys } from "../storage";
import { BAKEOFF_SCENES, type BakeoffScene } from "./scenes";

const ASPECT = "4:5" as const;

/* ------------------------------ import ------------------------------ */

/**
 * Import consenting volunteers from a folder with one subfolder per volunteer:
 *   <dir>/V01/selfie.jpg, photo1.jpg, photo2.jpg, photo3.jpg, consent.txt
 * consent.txt holds the reference of the signed consent form (required).
 */
export async function importVolunteers(dir: string, log: (s: string) => void = console.log) {
  const storage = getStorage();
  const face = getFaceService();
  const entries = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory());
  let imported = 0;
  for (const e of entries) {
    const code = e.name;
    const folder = path.join(dir, code);
    const files = await readdir(folder);
    const consentFile = files.find((f) => /^consent\.(txt|json)$/i.test(f));
    const selfieFile = files.find((f) => /^selfie\.(jpe?g|png|webp|heic)$/i.test(f));
    const photoFiles = files.filter((f) => /^photo\d*\.(jpe?g|png|webp|heic)$/i.test(f)).slice(0, 3);
    if (!consentFile || !selfieFile || !photoFiles.length) {
      log(`skip ${code}: needs consent.txt, selfie.jpg and photo1..3`);
      continue;
    }
    const existing = await getDb().select().from(bakeoffVolunteers).where(eq(bakeoffVolunteers.code, code));
    if (existing.length) {
      log(`skip ${code}: already imported`);
      continue;
    }
    const consentRef = (await readFile(path.join(folder, consentFile), "utf8")).trim().slice(0, 500);
    const selfie = await normalizePhoto(await readFile(path.join(folder, selfieFile)), 1600);
    const selfieKey = keys.bakeoff("volunteers", code, "selfie.jpg");
    await storage.put(selfieKey, selfie.buffer, "image/jpeg");
    const [vol] = await getDb().insert(bakeoffVolunteers).values({ code, consentRef, consentAt: new Date(), selfieKey }).returning();
    for (const [i, f] of photoFiles.entries()) {
      const photo = await normalizePhoto(await readFile(path.join(folder, f)));
      const cmp = await face.compareFaces(selfie.buffer, photo.buffer);
      const best = cmp.faces[0];
      if (!best) {
        log(`  ${code}/${f}: no face found, skipped`);
        continue;
      }
      if (best.similarity < env().UPLOAD_MATCH_THRESHOLD)
        log(`  ${code}/${f}: low match to selfie (${best.similarity.toFixed(1)}), kept for the bake-off`);
      const reference = await pixelateRegions(
        photo.buffer,
        cmp.faces.slice(1).map((x) => x.box),
      );
      const base = keys.bakeoff("volunteers", code, `photo${i + 1}`);
      await storage.put(`${base}.jpg`, photo.buffer, "image/jpeg");
      await storage.put(`${base}.reference.jpg`, reference, "image/jpeg");
      // Cutout for Keep-me-exact, same approach as the app (crop to the person, then segment).
      const region = personRegion(best.box);
      const px = {
        left: Math.round(region.left * photo.width),
        top: Math.round(region.top * photo.height),
        width: Math.round(region.width * photo.width),
        height: Math.round(region.height * photo.height),
      };
      px.width = Math.max(1, Math.min(px.width, photo.width - px.left));
      px.height = Math.max(1, Math.min(px.height, photo.height - px.top));
      let cutoutKey: string | null = null;
      let cutoutBox = null;
      try {
        const crop = await sharp(photo.buffer).extract(px).jpeg({ quality: 95 }).toBuffer();
        const faceInCrop = {
          left: (best.box.left - region.left) / region.width,
          top: (best.box.top - region.top) / region.height,
          width: best.box.width / region.width,
          height: best.box.height / region.height,
        };
        const rgba = await cutoutTracked(crop, { faceBox: faceInCrop });
        const b = await alphaBounds(rgba);
        if (b) {
          const m = await sharp(rgba).metadata();
          const trim = {
            left: Math.floor(b.left * (m.width ?? 1)),
            top: Math.floor(b.top * (m.height ?? 1)),
            width: Math.ceil(b.width * (m.width ?? 1)),
            height: Math.ceil(b.height * (m.height ?? 1)),
          };
          trim.width = Math.min(trim.width, (m.width ?? 1) - trim.left);
          trim.height = Math.min(trim.height, (m.height ?? 1) - trim.top);
          cutoutKey = `${base}.cutout.png`;
          await storage.put(cutoutKey, await sharp(rgba).extract(trim).png().toBuffer(), "image/png");
          cutoutBox = {
            left: (px.left + trim.left) / photo.width,
            top: (px.top + trim.top) / photo.height,
            width: trim.width / photo.width,
            height: trim.height / photo.height,
          };
        }
      } catch (err) {
        log(`  ${code}/${f}: cutout failed (${(err as Error).message}); exact mode will skip this photo`);
      }
      await getDb()
        .insert(bakeoffPhotos)
        .values({
          volunteerId: vol!.id,
          imageKey: `${base}.jpg`,
          referenceKey: `${base}.reference.jpg`,
          cutoutKey,
          cutoutBox,
          faceMatchScore: best.similarity,
        });
    }
    imported++;
    log(`imported ${code} (${photoFiles.length} photos)`);
  }
  return imported;
}

/* ------------------------------ plan ------------------------------ */

export type PlanOptions = {
  models: string[];
  modes: RequestMode[];
  stage: "screen" | "full";
  volunteerCodes?: string[];
  sceneIds?: string[];
  resolution?: "1K" | "2K" | "4K";
};

export async function resolveConfig(opts: PlanOptions): Promise<BakeoffRunConfig> {
  for (const m of opts.models) getModel(m);
  const vols = await getDb().select().from(bakeoffVolunteers).orderBy(asc(bakeoffVolunteers.code));
  let codes = opts.volunteerCodes?.length ? opts.volunteerCodes : vols.map((v) => v.code);
  if (opts.stage === "screen" && !opts.volunteerCodes?.length) codes = codes.slice(0, 5);
  const scenes = opts.sceneIds?.length ? opts.sceneIds : BAKEOFF_SCENES.filter((s) => opts.stage === "full" || s.screen).map((s) => s.id);
  return {
    models: opts.models,
    modes: opts.modes,
    sceneIds: scenes,
    volunteerCodes: codes,
    resolution: opts.resolution ?? "2K",
    stage: opts.stage,
  };
}

/** Matrix size and an up-front cost estimate, so nobody starts a $300 run by accident. */
export function estimateRun(config: BakeoffRunConfig) {
  const s = pipelineSettings();
  const perModel = config.models.map((key) => {
    const spec = getModel(key);
    const images = config.volunteerCodes.length * config.sceneIds.length * config.modes.length;
    const refs = Math.min(3, spec.maxInputImages);
    const gen = config.modes.reduce((sum, mode) => {
      const one = estimateCost(spec, {
        size: { aspect: ASPECT, resolution: config.resolution },
        references: Array(mode === "exact" ? 0 : refs).fill(null),
        base: mode === "exact" ? ({} as never) : undefined,
        count: 1,
      });
      const harmonize = mode === "exact" && s.harmonize === "model" ? one : 0;
      return sum + (one + harmonize) * config.volunteerCodes.length * config.sceneIds.length;
    }, 0);
    const checks = images * 4 * (env().FACE_DRIVER === "mock" ? 0 : REKOGNITION_PRICE.image);
    const judge = images * (env().LLM_DRIVER === "claude" ? 0.02 : 0);
    return { model: key, images, generationUsd: gen, checksUsd: checks, judgeUsd: judge, totalUsd: gen + checks + judge };
  });
  const images = perModel.reduce((n, m) => n + m.images, 0);
  return { perModel, images, totalUsd: perModel.reduce((n, m) => n + m.totalUsd, 0), humanRatingsNeeded: images * 3 };
}

export async function createRun(name: string, config: BakeoffRunConfig) {
  const est = estimateRun(config);
  const [run] = await getDb()
    .insert(bakeoffRuns)
    .values({ name, config, estimatedCostUsd: est.totalUsd.toFixed(3) })
    .returning();
  return run!;
}

/* ------------------------------ run ------------------------------ */

type Cell = { volunteerId: string; code: string; scene: BakeoffScene; model: string; mode: RequestMode };

async function runCell(runId: string, cell: Cell, resolution: "1K" | "2K" | "4K") {
  const db = getDb();
  const storage = getStorage();
  const settings = pipelineSettings();
  const [preset] = await db.select().from(presets).where(eq(presets.id, cell.scene.presetId));
  if (!preset) throw new Error(`Preset ${cell.scene.presetId} not found`);
  const [vol] = await db.select().from(bakeoffVolunteers).where(eq(bakeoffVolunteers.id, cell.volunteerId));
  const photos = await db.select().from(bakeoffPhotos).where(eq(bakeoffPhotos.volunteerId, cell.volunteerId));
  const selfie = await storage.get(vol!.selfieKey);
  const spec = getModel(cell.model);
  const scene = {
    sceneDescription: preset.scene,
    timeOfDay: preset.timeOfDay,
    lighting: preset.lighting,
    cameraStyle: preset.cameraStyle,
    pose: defaultPose(cell.mode, cell.scene.companions),
    placement: "framed naturally (off-center is fine)",
    tags: preset.tags,
    source: "preset" as const,
  };
  const base = buildPrompt({
    kind: "generate",
    mode: cell.mode,
    scene,
    outfit: "keep",
    companions: cell.scene.companions,
    aspect: ASPECT,
    resolution,
    // The Reimagine path below sends up to 3 photos.
    photos: Math.min(3, photos.length),
  });
  // Every model gets the same picture lines (the first of a mix), so they compare like for like.
  const prompt =
    cell.mode === "exact"
      ? base
      : [base, ...pictureLines({ companions: cell.scene.companions, scene, framing: "mix", expression: "mix" }, 0)].join("\n");
  const [row] = await db
    .insert(bakeoffImages)
    .values({ runId, volunteerId: cell.volunteerId, sceneId: cell.scene.id, model: cell.model, mode: cell.mode })
    .onConflictDoNothing()
    .returning();
  if (!row) return "skipped";
  const ctx = { candidateId: row.id };
  const started = performance.now();
  try {
    const canvas = aspectSize(ASPECT, resolution);
    const hints = {
      gradient: preset.gradient as [string, string],
      night: preset.tags.includes("night"),
      companions: cell.scene.companions.count,
      companionPlacement: cell.scene.companions.placement,
    };
    let img: Buffer;
    if (cell.mode === "exact") {
      const p = photos.find((x) => x.cutoutKey && x.cutoutBox);
      if (!p) throw new Error("No usable cutout for this volunteer");
      const cutout = await storage.get(p.cutoutKey!);
      const m = await sharp(cutout).metadata();
      const rect = placeCutout(
        canvas,
        { width: m.width ?? 1, height: m.height ?? 1 },
        { touchesBottom: p.cutoutBox!.top + p.cutoutBox!.height >= 0.97 },
      );
      const out = await generateImages(
        spec,
        {
          mode: "exact_background",
          references: [],
          base: { data: await composeOnCanvas(cutout, rect, canvas), mimeType: "image/png", role: "base" },
          mask: await editMask(cutout, rect, canvas),
          prompt,
          size: { aspect: ASPECT, resolution },
          count: 1,
          seed: randomInt(1, 2e9),
          hints,
        },
        ctx,
      );
      img = await fitToAspect(out.images[0]!.data, ASPECT, resolution);
      const cut = settings.harmonize === "local" ? await colorMatchCutout(cutout, img, 0.3) : cutout;
      img = await pasteBack(img, cut, rect);
    } else {
      const refs = await Promise.all(
        photos
          .slice(0, 3)
          .map(async (p) => ({ data: await storage.get(p.referenceKey), mimeType: "image/jpeg" as const, role: "identity" as const })),
      );
      const out = await generateImages(
        spec,
        { mode: "reimagine", references: refs, prompt, size: { aspect: ASPECT, resolution }, count: 1, seed: randomInt(1, 2e9), hints },
        ctx,
      );
      img = await fitToAspect(out.images[0]!.data, ASPECT, resolution);
    }
    const imageKey = keys.bakeoff("runs", runId, `${row.id}.jpg`);
    await storage.put(imageKey, await sharp(img).jpeg({ quality: 92 }).toBuffer(), "image/jpeg");
    // The same references production uses: the volunteer's photos, checked against the selfie.
    const references = await verifiedPhotoReferences(
      selfie,
      await Promise.all(photos.slice(0, 3).map((p) => storage.get(p.referenceKey))),
      settings,
      ctx,
    );
    const s = await scoreCandidate(
      {
        image: img,
        selfie,
        references,
        sceneDescription: scene.sceneDescription,
        tags: scene.tags,
        companions: cell.scene.companions,
        settings,
      },
      ctx,
    );
    const [{ cost }] = (await db
      .select({ cost: sql<string>`coalesce(sum(${modelCalls.costUsd}),0)::text` })
      .from(modelCalls)
      .where(eq(modelCalls.candidateId, row.id))) as [{ cost: string }];
    await db
      .update(bakeoffImages)
      .set({
        imageKey,
        compareFacesScore: s.likeness,
        cloneMaxScore: s.cloneMax,
        faceCount: s.faceCount,
        judge: s.judge,
        autoFailReasons: s.reasons,
        costUsd: cost,
        latencyMs: Math.round(performance.now() - started),
      })
      .where(eq(bakeoffImages.id, row.id));
    return "done";
  } catch (err) {
    await db
      .update(bakeoffImages)
      .set({ error: (err as Error).message.slice(0, 1000), latencyMs: Math.round(performance.now() - started) })
      .where(eq(bakeoffImages.id, row.id));
    return "error";
  }
}

/** Run (or resume) every cell of the matrix. Finished cells are skipped, so a crash or Ctrl-C loses nothing. */
export async function executeRun(
  name: string,
  opts: { concurrency?: number; onProgress?: (done: number, total: number, last: string) => void } = {},
) {
  const db = getDb();
  const [run] = await db.select().from(bakeoffRuns).where(eq(bakeoffRuns.name, name));
  if (!run) throw new NotFoundError(`No run named ${name}`);
  const vols = await db.select().from(bakeoffVolunteers).where(inArray(bakeoffVolunteers.code, run.config.volunteerCodes));
  const cells: Cell[] = [];
  for (const v of vols)
    for (const sceneId of run.config.sceneIds) {
      const scene = BAKEOFF_SCENES.find((s) => s.id === sceneId);
      if (!scene) continue;
      for (const model of run.config.models)
        for (const mode of run.config.modes) cells.push({ volunteerId: v.id, code: v.code, scene, model, mode });
    }
  await db
    .update(bakeoffRuns)
    .set({ status: "running", startedAt: run.startedAt ?? new Date() })
    .where(eq(bakeoffRuns.id, run.id));
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < cells.length) {
      const cell = cells[next++]!;
      const outcome = await runCell(run.id, cell, run.config.resolution);
      done++;
      opts.onProgress?.(done, cells.length, `${cell.code} ${cell.scene.id} ${cell.model} ${cell.mode}: ${outcome}`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? 4) }, worker));
  await db.update(bakeoffRuns).set({ status: "done", completedAt: new Date() }).where(eq(bakeoffRuns.id, run.id));
  return { cells: cells.length };
}

/* ------------------------------ raters ------------------------------ */

export async function addRater(code: string, kind: "stranger" | "self", volunteerCode?: string) {
  let volunteerId: string | null = null;
  if (kind === "self") {
    if (!volunteerCode) throw new UserError("volunteer_required", "Self raters need --volunteer");
    const [v] = await getDb().select().from(bakeoffVolunteers).where(eq(bakeoffVolunteers.code, volunteerCode));
    if (!v) throw new NotFoundError(`No volunteer ${volunteerCode}`);
    volunteerId = v.id;
  }
  const token = randomBytes(18).toString("base64url");
  const [r] = await getDb().insert(bakeoffRaters).values({ code, kind, volunteerId, token }).returning();
  return { ...r!, url: `${env().APP_URL}/bakeoff/rate?token=${token}` };
}

async function raterByToken(token: string) {
  const [r] = await getDb().select().from(bakeoffRaters).where(eq(bakeoffRaters.token, token));
  if (!r) throw new NotFoundError("Unknown rating link");
  return r;
}

/**
 * The next image for a rater, blind to model and mode. Strangers see images
 * with fewer than three stranger ratings; volunteers see only their own.
 */
export async function nextForRater(token: string) {
  const rater = await raterByToken(token);
  const db = getDb();
  const rated = db.select({ id: bakeoffRatings.imageId }).from(bakeoffRatings).where(eq(bakeoffRatings.raterId, rater.id));
  const base = and(sql`${bakeoffImages.imageKey} is not null`, sql`${bakeoffImages.id} not in (${rated})`);
  const where =
    rater.kind === "self"
      ? and(base, eq(bakeoffImages.volunteerId, rater.volunteerId!))
      : and(
          base,
          sql`(select count(*) from ${bakeoffRatings} r join ${bakeoffRaters} ra on ra.id = r.rater_id where r.image_id = ${bakeoffImages.id} and ra.kind = 'stranger') < 3`,
        );
  const [img] = await db.select().from(bakeoffImages).where(where).orderBy(sql`random()`).limit(1);
  const [{ total }] = (await db
    .select({ total: sql<number>`count(*)::int` })
    .from(bakeoffRatings)
    .where(eq(bakeoffRatings.raterId, rater.id))) as [{ total: number }];
  if (!img) return { done: true as const, rated: total };
  const storage = getStorage();
  const [vol] = await db.select().from(bakeoffVolunteers).where(eq(bakeoffVolunteers.id, img.volunteerId));
  const photos = await db.select().from(bakeoffPhotos).where(eq(bakeoffPhotos.volunteerId, img.volunteerId));
  const scene = BAKEOFF_SCENES.find((s) => s.id === img.sceneId);
  const [preset] = scene ? await db.select().from(presets).where(eq(presets.id, scene.presetId)) : [];
  return {
    done: false as const,
    rated: total,
    kind: rater.kind,
    image: { id: img.id, url: await storage.signedUrl(img.imageKey!, { expiresInSeconds: 900 }) },
    references: await Promise.all(
      [vol!.selfieKey, ...photos.map((p) => p.imageKey)].map((k) => storage.signedUrl(k, { expiresInSeconds: 900 })),
    ),
    request: preset
      ? `${preset.name}${scene!.companions.count ? ` with ${scene!.companions.count} companions (${scene!.companions.mood})` : ", alone"}`
      : img.sceneId,
  };
}

export async function saveRating(
  token: string,
  imageId: string,
  r: { samePerson: number; realPhoto: boolean; artifacts: string[]; promptMatch: number },
) {
  const rater = await raterByToken(token);
  if (r.samePerson < 1 || r.samePerson > 5 || r.promptMatch < 1 || r.promptMatch > 5)
    throw new UserError("bad_rating", "Ratings are 1 to 5.");
  await getDb()
    .insert(bakeoffRatings)
    .values({
      imageId,
      raterId: rater.id,
      samePerson: r.samePerson,
      realPhoto: r.realPhoto,
      artifacts: r.artifacts.slice(0, 10),
      promptMatch: r.promptMatch,
    })
    .onConflictDoUpdate({
      target: [bakeoffRatings.imageId, bakeoffRatings.raterId],
      set: { samePerson: r.samePerson, realPhoto: r.realPhoto, artifacts: r.artifacts.slice(0, 10), promptMatch: r.promptMatch },
    });
}

/* ------------------------------ report ------------------------------ */

function countBy(xs: string[]): Record<string, number> {
  const m: Record<string, number> = {};
  for (const x of xs) m[x] = (m[x] ?? 0) + 1;
  return m;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const quantile = (xs: number[], q: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
};
const choose = (n: number, k: number) => {
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
};
/** P(at least k of n pass) for an independent per-candidate pass rate p. */
export const atLeast = (p: number, n: number, k: number) => {
  let s = 0;
  for (let i = k; i <= n; i++) s += choose(n, i) * p ** i * (1 - p) ** (n - i);
  return s;
};

export async function report(name: string) {
  const db = getDb();
  const [run] = await db.select().from(bakeoffRuns).where(eq(bakeoffRuns.name, name));
  if (!run) throw new NotFoundError(`No run named ${name}`);
  const images = await db.select().from(bakeoffImages).where(eq(bakeoffImages.runId, run.id));
  const ratings = images.length
    ? await db
        .select({
          imageId: bakeoffRatings.imageId,
          kind: bakeoffRaters.kind,
          samePerson: bakeoffRatings.samePerson,
          realPhoto: bakeoffRatings.realPhoto,
          artifacts: bakeoffRatings.artifacts,
          promptMatch: bakeoffRatings.promptMatch,
        })
        .from(bakeoffRatings)
        .innerJoin(bakeoffRaters, eq(bakeoffRaters.id, bakeoffRatings.raterId))
        .where(
          inArray(
            bakeoffRatings.imageId,
            images.map((i) => i.id),
          ),
        )
    : [];
  const byImage = new Map<string, typeof ratings>();
  for (const r of ratings) byImage.set(r.imageId, [...(byImage.get(r.imageId) ?? []), r]);
  const s = pipelineSettings();
  const n = s.candidatesPerBatch;
  const k = s.resultsPerRequest;

  const groups = new Map<string, typeof images>();
  for (const img of images) groups.set(`${img.model}|${img.mode}`, [...(groups.get(`${img.model}|${img.mode}`) ?? []), img]);
  const rows = [...groups.entries()].map(([key, imgs]) => {
    const [model, mode] = key.split("|") as [string, RequestMode];
    const ok = imgs.filter((i) => !i.error && i.imageKey);
    const strangers = ok.flatMap((i) => (byImage.get(i.id) ?? []).filter((r) => r.kind === "stranger"));
    const selfs = ok.flatMap((i) => (byImage.get(i.id) ?? []).filter((r) => r.kind === "self"));
    const passRate = ok.length ? ok.filter((i) => i.autoFailReasons.length === 0).length / ok.length : 0;
    const costs = ok.map((i) => Number(i.costUsd));
    const lat = ok.map((i) => i.latencyMs ?? 0);
    const genCost = mean(costs) ?? 0;
    // Expected cost per request: six candidates, plus a second batch whenever fewer than four pass.
    const pSecond = 1 - atLeast(passRate, n, k);
    return {
      model,
      mode,
      images: imgs.length,
      errors: imgs.length - ok.length,
      samePersonStrangers: mean(strangers.map((r) => r.samePerson)),
      samePersonSelf: mean(selfs.map((r) => r.samePerson)),
      realPhotoRate: strangers.length ? strangers.filter((r) => r.realPhoto).length / strangers.length : null,
      promptMatch: mean(strangers.map((r) => r.promptMatch)),
      artifactRate: strangers.length ? strangers.filter((r) => r.artifacts.length > 0).length / strangers.length : null,
      compareFacesMean: mean(ok.map((i) => i.compareFacesScore ?? 0)),
      autoPassRate: passRate,
      passesPerSix: passRate * n,
      pAtLeast4of6: atLeast(passRate, n, k),
      costPerImage: genCost,
      expectedCostPerRequest: genCost * n * (1 + pSecond),
      latencyP50: quantile(lat, 0.5),
      latencyP90: quantile(lat, 0.9),
      topFailReasons: Object.entries(countBy(ok.flatMap((i) => i.autoFailReasons)))
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4),
    };
  });

  // Threshold calibration: which CompareFaces score best predicts "same person" (mean human rating >= 4)?
  const labeled = images
    .filter((i) => i.compareFacesScore !== null && (byImage.get(i.id) ?? []).length)
    .map((i) => ({ score: i.compareFacesScore!, same: (mean((byImage.get(i.id) ?? []).map((r) => r.samePerson)) ?? 0) >= 4 }));
  const calibration = [80, 85, 88, 90, 92, 94, 95, 96, 97, 98].map((t) => {
    const pass = labeled.filter((l) => l.score >= t);
    const tp = pass.filter((l) => l.same).length;
    const positives = labeled.filter((l) => l.same).length;
    return {
      threshold: t,
      passRate: labeled.length ? pass.length / labeled.length : null,
      precision: pass.length ? tp / pass.length : null,
      recall: positives ? tp / positives : null,
    };
  });
  const recommended = calibration.find((c) => c.precision !== null && c.precision >= 0.9 && (c.passRate ?? 0) > 0)?.threshold ?? null;

  const gateA = rows.map((r) => ({
    model: r.model,
    mode: r.mode,
    samePerson: r.samePersonStrangers !== null && r.samePersonStrangers >= 4,
    realPhoto: r.realPhotoRate !== null && r.realPhotoRate >= 0.8,
    fourOfSix: r.passesPerSix >= 4,
    pass:
      r.samePersonStrangers !== null &&
      r.samePersonStrangers >= 4 &&
      r.realPhotoRate !== null &&
      r.realPhotoRate >= 0.8 &&
      r.passesPerSix >= 4,
  }));
  return {
    run,
    rows,
    calibration,
    recommendedLikenessThreshold: recommended,
    gateA,
    ratings: ratings.length,
    labeledImages: labeled.length,
  };
}

export function reportMarkdown(r: Awaited<ReturnType<typeof report>>): string {
  const f = (v: number | null | undefined, d = 2) => (v === null || v === undefined ? "—" : v.toFixed(d));
  const p = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${Math.round(v * 100)}%`);
  const lines = [
    `# Bake-off report: ${r.run.name}`,
    "",
    `Stage ${r.run.config.stage} · ${r.run.config.volunteerCodes.length} volunteers · ${r.run.config.sceneIds.length} scenes · ${r.run.config.resolution} · ${r.ratings} human ratings on ${r.labeledImages} images`,
    "",
    "## Results by model and mode",
    "",
    "| Model | Mode | Images | Same person (strangers) | Same person (self) | Real photo | Prompt match | CompareFaces | Auto pass | Passes per 6 | P(≥4 of 6) | $/image | Expected $/request | p50 / p90 latency |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...r.rows.map(
      (x) =>
        `| ${x.model} | ${x.mode} | ${x.images}${x.errors ? ` (${x.errors} errors)` : ""} | ${f(x.samePersonStrangers)} | ${f(x.samePersonSelf)} | ${p(x.realPhotoRate)} | ${f(x.promptMatch)} | ${f(x.compareFacesMean, 1)} | ${p(x.autoPassRate)} | ${f(x.passesPerSix, 1)} | ${p(x.pAtLeast4of6)} | $${f(x.costPerImage, 3)} | $${f(x.expectedCostPerRequest, 3)} | ${x.latencyP50 ?? "—"} / ${x.latencyP90 ?? "—"} ms |`,
    ),
    "",
    "Expected $/request includes a second batch whenever fewer than 4 of 6 pass. Check costs (Rekognition, LLM judge) are included per image.",
    "",
    "## Gate A",
    "",
    "| Model | Mode | Same person ≥ 4.0 | Real photo ≥ 80% | ≥ 4 of 6 pass | Gate |",
    "| --- | --- | --- | --- | --- | --- |",
    ...r.gateA.map(
      (g) =>
        `| ${g.model} | ${g.mode} | ${g.samePerson ? "✓" : "✗"} | ${g.realPhoto ? "✓" : "✗"} | ${g.fourOfSix ? "✓" : "✗"} | **${g.pass ? "PASS" : "fail"}** |`,
    ),
    "",
    "## Likeness threshold calibration",
    "",
    'Ground truth: mean human "same person" rating ≥ 4. Precision = share of images at or above the threshold that people judged the same person.',
    "",
    "| CompareFaces threshold | Pass rate | Precision | Recall |",
    "| --- | --- | --- | --- |",
    ...r.calibration.map((c) => `| ${c.threshold} | ${p(c.passRate)} | ${p(c.precision)} | ${p(c.recall)} |`),
    "",
    `Recommended LIKENESS_THRESHOLD (lowest with ≥ 90% precision): **${r.recommendedLikenessThreshold ?? "not enough rated data"}**`,
    "",
    "## Top automatic fail reasons",
    "",
    ...r.rows.map((x) => `- ${x.model} / ${x.mode}: ${x.topFailReasons.map(([k, v]) => `${k} ${v}`).join(", ") || "none"}`),
  ];
  return lines.join("\n");
}

export async function listRuns() {
  return getDb().select().from(bakeoffRuns).orderBy(asc(bakeoffRuns.createdAt));
}
