import { randomInt } from "node:crypto";
import { and, desc, eq, inArray, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import sharp from "sharp";
import { buildPrompt, defaultPose, harmonizePrompt, type Outfit, pictureLines, resolveStyle } from "../content/prompt-template";
import { checkText } from "../content/rules";
import { refundRequest } from "../credits/ledger";
import { getDb } from "../db/client";
import { candidates, flags, modelCalls, presets, requests, results, type SceneSpec, uploads, users } from "../db/schema";
import { env } from "../env";
import { UserError } from "../errors";
import { recordEvent } from "../events";
import { colorMatchCutout, composeOnCanvas, editMask, pasteBack, pasteBackFace, placeCutout, type Rect } from "../images/compose";
import { finishPhoto } from "../images/finish";
import { type Aspect, aspectSize, fitToAspect, forAnalysis, type Resolution } from "../images/process";
import { readLabel } from "../labeler/c2pa";
import { getLlm, refusalMessageFor } from "../llm";
import { generateImages, isBlockedError } from "../models/adapter";
import { compareModelKeys, getModel } from "../models/catalog";
import type { GenerateRequest, ImageInput, ModelSpec } from "../models/types";
import { getStorage, keys } from "../storage";
import type { CallContext } from "../telemetry";
import { getUser } from "../users";
import { deliverResult } from "./deliver";
import { LeaseLostError } from "./lease";
import { assertFaceChecksAllowed, verifiedPhotoReferences } from "./likeness";
import { TERMINAL_STATUSES } from "./requests";
import { scoreCandidate } from "./score";
import { type PipelineSettings, pipelineSettings } from "./settings";
import { runCutout } from "./uploads";
import { loadSelfie } from "./verification";

type RequestRow = typeof requests.$inferSelect;
type PresetRow = typeof presets.$inferSelect;

type ExactInputs = {
  cutout: Buffer;
  rect: Rect;
  canvas: { width: number; height: number };
  base: Buffer;
  mask: Buffer;
  faceInCutout?: { left: number; top: number; width: number; height: number };
};

type Prepared = {
  scene: SceneSpec;
  prompt: string;
  refs: ImageInput[];
  /** The user's photos, cropped to their face and checked against the selfie, for face scores. */
  faceRefs: Buffer[];
  exact?: ExactInputs;
  refineBase?: Buffer;
  preset?: PresetRow;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function sceneFromPreset(p: PresetRow, req: Pick<RequestRow, "mode" | "companions">): SceneSpec {
  return {
    sceneDescription: p.scene,
    timeOfDay: p.timeOfDay,
    lighting: p.lighting,
    cameraStyle: p.cameraStyle,
    pose: defaultPose(req.mode, req.companions),
    placement: "framed naturally (off-center is fine)",
    tags: p.tags,
    source: "preset",
  };
}

/**
 * Write to the request only while this run holds it: `attempts` identifies
 * the run (each claim bumps it), and finished requests are never changed.
 * Throws LeaseLostError when another run has taken over.
 */
async function update(req: RequestRow, patch: Partial<typeof requests.$inferInsert>) {
  const rows = await getDb()
    .update(requests)
    .set(patch)
    .where(and(eq(requests.id, req.id), eq(requests.attempts, req.attempts), notInArray(requests.status, TERMINAL_STATUSES)))
    .returning({ id: requests.id });
  if (!rows.length) throw new LeaseLostError(req.id);
}

/**
 * End a run early, once. With nothing delivered the request fails (or is
 * refused) and the credit is refunded. If earlier runs already delivered
 * photos, it ends as partial and keeps the charge, as a normal short result
 * would. The request row is locked, so two runs can't both end it or refund.
 */
async function finish(
  req: RequestRow,
  status: "failed" | "refused",
  note: string,
  error?: string,
  extra: Partial<typeof requests.$inferInsert> = {},
): Promise<void> {
  const outcome = await getDb().transaction(async (tx) => {
    // Lock the user before the request, the same order an account deletion's cascade takes, so the two can't deadlock.
    const [owner] = await tx.select({ id: users.id }).from(users).where(eq(users.id, req.userId)).for("no key update");
    if (!owner) return null;
    const [current] = await tx
      .select({ status: requests.status, attempts: requests.attempts })
      .from(requests)
      .where(eq(requests.id, req.id))
      .for("update");
    if (!current || TERMINAL_STATUSES.includes(current.status) || current.attempts !== req.attempts) return null;
    const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(results).where(eq(results.requestId, req.id))) as [
      { n: number },
    ];
    const base = { error: error?.slice(0, 2000), completedAt: new Date(), statusDetail: null, ...extra };
    if (n > 0 && status === "failed") {
      const target = pipelineSettings().resultsPerRequest;
      const complete = n >= target;
      await tx
        .update(requests)
        .set({
          ...base,
          status: complete ? "complete" : "partial",
          note: complete ? null : `Only ${n} of ${target} versions could be finished.`,
        })
        .where(eq(requests.id, req.id));
      return "delivered" as const;
    }
    await refundRequest(tx, req, `${status}: ${note}`);
    await tx
      .update(requests)
      .set({ ...base, status, note, refundedAt: req.creditsCharged > 0 ? new Date() : null })
      .where(eq(requests.id, req.id));
    return status;
  });
  if (outcome) await recordEvent(req.userId, outcome === "delivered" ? "request_completed" : `request_${outcome}`, { requestId: req.id });
}

/** Spec step 3: write the scene prompt, applying the content rules first. */
async function prepareScene(
  req: RequestRow,
  ctx: CallContext,
): Promise<{ scene: SceneSpec; prompt: string; preset?: PresetRow } | { refused: string }> {
  const db = getDb();
  const preset = req.scenePreset ? (await db.select().from(presets).where(eq(presets.id, req.scenePreset)))[0] : undefined;
  // A resumed run keeps the scene and prompt an earlier run wrote, so all results match and nothing is moderated twice.
  if (req.prompt && req.scene) return { scene: req.scene, prompt: req.prompt, preset };
  const promptArgs = (scene: SceneSpec) => ({
    mode: req.mode,
    scene,
    outfit: req.outfit as Outfit,
    companions: req.companions,
    aspect: req.aspect as Aspect,
    resolution: req.resolution as Resolution,
    photos: req.uploadIds.length,
    style: req.style,
  });

  if (req.kind === "refine") {
    const out = await getLlm().writeRefinement(req.refineText ?? "", ctx);
    if (out.decision === "refuse") return { refused: refusalMessageFor(out.refusal_category, out.refusal_message) };
    const hits = checkText(out.instruction);
    if (hits.length) return { refused: hits[0]!.message };
    const scene =
      req.scene ??
      (preset
        ? sceneFromPreset(preset, req)
        : {
            sceneDescription: req.userText ?? "",
            timeOfDay: "",
            lighting: "",
            cameraStyle: "natural photo",
            pose: "",
            placement: "",
            tags: [],
            source: "llm" as const,
          });
    return { scene, prompt: buildPrompt({ ...promptArgs(scene), kind: "refine", refineText: out.instruction }), preset };
  }

  if (preset && !req.userText) {
    // Presets skip the LLM: curated text, faster, and nothing to moderate.
    const scene = sceneFromPreset(preset, req);
    return { scene, prompt: buildPrompt({ ...promptArgs(scene), kind: "generate" }), preset };
  }

  const out = await getLlm().writeScene(
    { preset: preset ?? null, userText: req.userText, mode: req.mode, companions: req.companions },
    ctx,
  );
  if (out.decision === "refuse") return { refused: refusalMessageFor(out.refusal_category, out.refusal_message) };
  // Defense in depth: the LLM's own output must also pass the deterministic rules.
  const hits = checkText([out.scene_description, out.pose, out.placement, out.lighting].join(" \n "));
  if (hits.length) return { refused: hits[0]!.message };
  const scene: SceneSpec = {
    sceneDescription: out.scene_description,
    timeOfDay: out.time_of_day,
    lighting: out.lighting,
    cameraStyle: out.camera_style,
    pose: req.mode === "exact" ? "as in the photo" : out.pose || defaultPose(req.mode, req.companions),
    placement: out.placement,
    tags: out.scene_tags as SceneSpec["tags"],
    source: getLlm().provider === "mock" ? "mock" : "llm",
    removedNames: out.removed_names.length ? out.removed_names : undefined,
  };
  return { scene, prompt: buildPrompt({ ...promptArgs(scene), kind: "generate" }), preset };
}

/** Wait briefly for a background cutout, then run it inline if it's still pending. */
/** The photos in the order the user picked them: the first is "the" photo (its clothes, its cutout). */
function inRequestOrder<T extends { id: string }>(req: RequestRow, rows: T[]): T[] {
  return [...rows].sort((a, b) => req.uploadIds.indexOf(a.id) - req.uploadIds.indexOf(b.id));
}

async function readyCutoutUpload(req: RequestRow) {
  const db = getDb();
  for (let i = 0; i < 30; i++) {
    const ups = inRequestOrder(req, await db.select().from(uploads).where(inArray(uploads.id, req.uploadIds)));
    const ready = ups.find((u) => u.cutoutStatus === "ready" && u.cutoutKey);
    if (ready) return ready;
    if (!ups.some((u) => u.cutoutStatus === "pending")) return undefined;
    await sleep(500);
  }
  const pending = (
    await db
      .select()
      .from(uploads)
      .where(and(inArray(uploads.id, req.uploadIds), eq(uploads.cutoutStatus, "pending")))
  )[0];
  if (!pending) return undefined;
  const done = await runCutout(pending.id);
  return done.cutoutStatus === "ready" ? done : undefined;
}

/** Up to this many photos go to the image model full size (2048 pixels on the long side). */
const FULL_SIZE_MODEL_REFERENCES = 3;
/** Beyond that, each goes at this size, so 6 photos make about as large a request as 3 full-size ones. */
const SMALLER_REFERENCE_EDGE = 1536;

export async function modelReferences(refs: ImageInput[]): Promise<ImageInput[]> {
  if (refs.length <= FULL_SIZE_MODEL_REFERENCES) return refs;
  return Promise.all(
    refs.map(async (r) => ({ ...r, data: await forAnalysis(r.data, SMALLER_REFERENCE_EDGE, 90), mimeType: "image/jpeg" as const })),
  );
}

async function prepareInputs(
  req: RequestRow,
  selfie: Buffer,
  settings: PipelineSettings,
): Promise<Pick<Prepared, "refs" | "faceRefs" | "exact" | "refineBase">> {
  const db = getDb();
  const storage = getStorage();
  const ups = inRequestOrder(req, await db.select().from(uploads).where(inArray(uploads.id, req.uploadIds)));
  if (ups.length !== req.uploadIds.length || ups.some((u) => u.deletedAt || u.status !== "accepted" || !u.referenceKey)) {
    throw new UserError("upload_gone", "One of your photos was deleted. Upload it again and retry.");
  }
  const refs: ImageInput[] = await Promise.all(
    ups.map(async (u) => ({ data: await storage.get(u.referenceKey!), mimeType: "image/jpeg" as const, role: "identity" as const })),
  );
  // Checked before anything is generated, so bad AWS keys fail the request before any model is paid for.
  await assertFaceChecksAllowed({ requestId: req.id });
  const faceRefs = await verifiedPhotoReferences(
    selfie,
    refs.map((r) => r.data),
    settings,
    { requestId: req.id },
  );
  const canvas = aspectSize(req.aspect as Aspect, req.resolution as Resolution);

  let exact: ExactInputs | undefined;
  if (req.mode === "exact") {
    const up = await readyCutoutUpload(req);
    if (!up?.cutoutKey || !up.cutoutBox)
      throw new UserError("no_cutout", "We couldn't cut you out of your photo. Try Reimagine or another photo.");
    const cutout = await storage.get(up.cutoutKey);
    const meta = await sharp(cutout).metadata();
    const touchesBottom = up.cutoutBox.top + up.cutoutBox.height >= 0.97;
    const rect = placeCutout(canvas, { width: meta.width ?? 1, height: meta.height ?? 1 }, { touchesBottom });
    const faceInCutout = up.faceBox
      ? {
          left: (up.faceBox.left - up.cutoutBox.left) / up.cutoutBox.width,
          top: (up.faceBox.top - up.cutoutBox.top) / up.cutoutBox.height,
          width: up.faceBox.width / up.cutoutBox.width,
          height: up.faceBox.height / up.cutoutBox.height,
        }
      : undefined;
    exact = {
      cutout,
      rect,
      canvas,
      base: await composeOnCanvas(cutout, rect, canvas),
      mask: await editMask(cutout, rect, canvas),
      faceInCutout,
    };
  }

  let refineBase: Buffer | undefined;
  if (req.kind === "refine" && req.baseResultId) {
    const [r] = await db.select().from(results).where(eq(results.id, req.baseResultId));
    if (!r || r.deletedAt) throw new UserError("base_gone", "The photo you were refining was deleted.");
    refineBase = await sharp(await storage.get(r.imageKey))
      .resize(canvas.width, canvas.height, { fit: "cover" })
      .png()
      .toBuffer();
  }
  // Face checks above used the full-size photos; the model gets smaller copies when there are many.
  return { refs: await modelReferences(refs), faceRefs, exact, refineBase };
}

/**
 * The lines added to one picture's prompt (framing, moment, cast, expression), or null: Keep me exact and
 * refinements keep the person as they are.
 */
export function picturePromptLines(
  req: Pick<RequestRow, "kind" | "companions" | "framing" | "expression">,
  p: Pick<Prepared, "scene" | "exact" | "refineBase">,
  index: number,
): string[] | null {
  if ((req.kind === "refine" && p.refineBase) || p.exact) return null;
  return pictureLines({ companions: req.companions, scene: p.scene, framing: req.framing, expression: req.expression }, index);
}

/** The finish the request asked for: black and white for that style, and film grain when switched on. */
export function finishFor(req: Pick<RequestRow, "style" | "grain">, scene: Pick<SceneSpec, "tags">, seed: number) {
  const mono = resolveStyle(req.style, scene.tags) === "bw";
  return (img: Buffer) => finishPhoto(img, { mono, grain: req.grain, seed });
}

export function generateRequestFor(
  req: RequestRow,
  p: Pick<Prepared, "scene" | "prompt" | "refs" | "exact" | "refineBase" | "preset">,
  seed: number,
  signal: AbortSignal,
  index = 0,
): GenerateRequest {
  const size = { aspect: req.aspect as Aspect, resolution: req.resolution as Resolution };
  const hints = {
    gradient: (p.preset?.gradient?.length === 2 ? p.preset.gradient : undefined) as [string, string] | undefined,
    night: p.scene.tags.includes("night"),
    companions: req.companions.count,
    companionPlacement: req.companions.placement,
  };
  if (req.kind === "refine" && p.refineBase) {
    return {
      mode: "refine",
      // Original references always come along so likeness drift can't compound across refinements.
      references: p.exact ? [] : p.refs,
      base: { data: p.refineBase, mimeType: "image/png", role: "base" },
      mask: p.exact?.mask,
      prompt: p.prompt,
      size,
      count: 1,
      seed,
      signal,
      hints,
    };
  }
  if (p.exact) {
    return {
      mode: "exact_background",
      references: [],
      base: { data: p.exact.base, mimeType: "image/png", role: "base" },
      mask: p.exact.mask,
      prompt: p.prompt,
      size,
      count: 1,
      seed,
      signal,
      hints,
    };
  }
  // Each picture gets its own framing, moment, companions and expression (see pictureLines).
  const lines = picturePromptLines(req, p, index);
  const prompt = lines ? [p.prompt, ...lines].join("\n") : p.prompt;
  return { mode: "reimagine", references: p.refs, prompt, size, count: 1, seed, signal, hints };
}

/** Spec steps 4-5 for one candidate: generate, post-process, store, score. */
async function produceCandidate(
  req: RequestRow,
  row: typeof candidates.$inferSelect,
  model: ModelSpec,
  p: Prepared,
  selfie: Buffer,
  settings: PipelineSettings,
  signal: AbortSignal,
  moment = 0,
) {
  const db = getDb();
  const storage = getStorage();
  const started = performance.now();
  const ctx = { requestId: req.id, candidateId: row.id };
  try {
    const out = await generateImages(model, generateRequestFor(req, p, row.seed, signal, moment), ctx);
    const raw = out.images[0];
    if (!raw) throw new Error("Model returned no image");
    let img = await fitToAspect(raw.data, req.aspect as Aspect, req.resolution as Resolution);
    if (p.exact) {
      // Keep me exact: the user's own pixels go back on top, pixel for pixel.
      const cut = settings.harmonize === "local" ? await colorMatchCutout(p.exact.cutout, img, 0.3) : p.exact.cutout;
      img = await pasteBack(img, cut, p.exact.rect);
    }
    // Black and white and film grain cover the whole picture, the user's own pixels included, before the checks.
    img = await finishFor(req, p.scene, row.seed)(img);
    const imageKey = keys.candidate(req.userId, req.id, row.id);
    await storage.put(imageKey, img, "image/png");
    let rawKey: string | null = null;
    if ((await readLabel(raw.data, raw.mimeType)).present) {
      // Keep the provider's own Content Credentials to carry them forward as an ingredient.
      rawKey = keys.candidateRaw(req.userId, req.id, row.id, raw.mimeType.includes("png") ? "png" : "jpg");
      await storage.put(rawKey, raw.data, raw.mimeType);
    }
    await db
      .update(candidates)
      .set({ status: "scoring", imageKey, rawKey, model: out.modelKey, costUsd: out.costUsd.toFixed(5) })
      .where(eq(candidates.id, row.id));
    const s = await scoreCandidate(
      {
        image: img,
        selfie,
        references: p.faceRefs,
        sceneDescription: p.scene.sceneDescription,
        tags: p.scene.tags,
        companions: req.companions,
        settings,
      },
      ctx,
    );
    await db
      .update(candidates)
      .set({
        status: s.passed ? "passed" : "failed",
        passed: s.passed,
        likenessScore: s.likeness,
        cloneMaxScore: s.cloneMax,
        qualityScore: s.quality,
        quality: s.judge,
        safetyFlags: s.safety,
        faceCount: s.faceCount,
        failReasons: s.reasons,
        rankScore: s.rank,
        latencyMs: Math.round(performance.now() - started),
      })
      .where(eq(candidates.id, row.id));
  } catch (err) {
    const blocked = isBlockedError(err);
    const timedOut = signal.aborted;
    await db
      .update(candidates)
      .set({
        status: blocked ? "failed" : "error",
        failReasons: blocked ? ["provider_blocked"] : timedOut ? ["timeout"] : [],
        error: (err as Error).message?.slice(0, 1000),
        latencyMs: Math.round(performance.now() - started),
      })
      .where(eq(candidates.id, row.id));
    // AWS refusing the keys fails every candidate the same way: stop the request instead of paying for more images.
    if ((err as Error)?.name === "RekognitionAccessError") throw err;
  }
}

async function runBatch(
  req: RequestRow,
  batch: number,
  models: ModelSpec[],
  p: Prepared,
  selfie: Buffer,
  settings: PipelineSettings,
  stop?: AbortSignal,
) {
  // Comparing models: candidates take turns, and pictures in the same "round" share a moment so they compare fairly.
  const perRound = Math.ceil(settings.candidatesPerBatch / models.length);
  const momentIndex = (idx: number) => (batch - 1) * perRound + Math.floor(idx / models.length);
  const rows = await getDb()
    .insert(candidates)
    .values(
      Array.from({ length: settings.candidatesPerBatch }, (_, i) => ({
        requestId: req.id,
        batch,
        idx: i,
        seed: randomInt(1, 2_000_000_000),
        model: models[i % models.length]!.key,
        moment: picturePromptLines(req, p, momentIndex(i))?.join("\n") ?? null,
        status: "generating" as const,
      })),
    )
    .returning();
  // A batch deadline keeps the request near the 45-second target even when a provider stalls.
  const timeout = AbortSignal.timeout(settings.batchDeadlineMs);
  const deadline = stop ? AbortSignal.any([timeout, stop]) : timeout;
  const settled = await Promise.allSettled(
    rows.map((row) => produceCandidate(req, row, getModel(row.model), p, selfie, settings, deadline, momentIndex(row.idx))),
  );
  const denied = settled.find((s) => s.status === "rejected" && (s.reason as Error)?.name === "RekognitionAccessError");
  if (denied) throw (denied as PromiseRejectedResult).reason;
}

/** Keep me exact, pass 2 (HARMONIZE=model), only for the chosen four; falls back to pass 1 on any problem. */
async function harmonizeChosen(
  req: RequestRow,
  img: Buffer,
  model: ModelSpec,
  p: Prepared,
  selfie: Buffer,
  settings: PipelineSettings,
  candidateId: string,
): Promise<{ image: Buffer; harmonized: boolean }> {
  if (!p.exact || settings.harmonize !== "model") return { image: img, harmonized: false };
  try {
    const out = await generateImages(
      model,
      {
        mode: "harmonize",
        references: [],
        base: { data: img, mimeType: "image/png", role: "base" },
        prompt: harmonizePrompt(p.scene),
        size: { aspect: req.aspect as Aspect, resolution: req.resolution as Resolution },
        count: 1,
        seed: randomInt(1, 2_000_000_000),
      },
      { requestId: req.id, candidateId },
    );
    let h = await fitToAspect(out.images[0]!.data, req.aspect as Aspect, req.resolution as Resolution);
    if (p.exact.faceInCutout) h = await pasteBackFace(h, p.exact.cutout, p.exact.rect, p.exact.faceInCutout);
    h = await finishFor(req, p.scene, 1)(h);
    const recheck = await scoreCandidate(
      {
        image: h,
        selfie,
        references: p.faceRefs,
        sceneDescription: p.scene.sceneDescription,
        tags: p.scene.tags,
        companions: req.companions,
        settings,
        skipJudge: true,
      },
      { requestId: req.id, candidateId },
    );
    return recheck.passed ? { image: h, harmonized: true } : { image: img, harmonized: false };
  } catch (err) {
    console.warn(`[pipeline] harmonize failed for ${candidateId}: ${(err as Error).message}`);
    return { image: img, harmonized: false };
  }
}

/**
 * When the face match alone held pictures back, point to the pass mark. `all` is true when every
 * picture that didn't pass failed only on the face match (so the note can say that's why).
 */
async function passMarkHint(req: RequestRow, passMark: number): Promise<{ text: string; all: boolean } | null> {
  if (env().FACE_DRIVER === "mock") return null;
  const failed = await getDb()
    .select({ reasons: candidates.failReasons })
    .from(candidates)
    .where(and(eq(candidates.requestId, req.id), eq(candidates.passed, false)));
  const faceOnly = failed.filter((c) => c.reasons.length === 1 && c.reasons[0] === "likeness");
  if (!faceOnly.length) return null;
  return {
    text: `Your face match pass mark is ${Math.round(passMark * 10) / 10}; you can change it in Settings.`,
    all: faceOnly.length === failed.length,
  };
}

async function flagSafetyFailures(req: RequestRow) {
  const db = getDb();
  const failed = await db
    .select({ id: candidates.id, reasons: candidates.failReasons })
    .from(candidates)
    .where(and(eq(candidates.requestId, req.id), eq(candidates.passed, false)));
  const safety = failed.filter((c) =>
    c.reasons.some((r) => r.startsWith("unsafe:") || r === "celebrity" || r === "provider_blocked" || r === "clone"),
  );
  if (!safety.length) return;
  const counts: Record<string, number> = {};
  for (const c of safety) for (const r of c.reasons) counts[r] = (counts[r] ?? 0) + 1;
  await db.insert(flags).values({
    objectType: "request",
    objectId: req.id,
    userId: req.userId,
    reason: "safety_checks_failed",
    source: "auto",
    details: { counts, candidateIds: safety.map((c) => c.id) },
  });
}

/** How long a run's claim lasts without renewal. A run renews it every LEASE_RENEW_MS while alive. */
export const LEASE_SECONDS = 90;
const LEASE_RENEW_MS = 30_000;

/**
 * Take the request's lease if no live run holds it. Returns the row, or
 * undefined when the request is finished or another run is working on it.
 */
async function claimRequest(requestId: string): Promise<RequestRow | undefined> {
  const [row] = await getDb()
    .update(requests)
    .set({ leaseUntil: sql`now() + make_interval(secs => ${LEASE_SECONDS})`, attempts: sql`${requests.attempts} + 1` })
    .where(
      and(
        eq(requests.id, requestId),
        notInArray(requests.status, TERMINAL_STATUSES),
        or(isNull(requests.leaseUntil), lt(requests.leaseUntil, sql`now()`)),
      ),
    )
    .returning();
  return row;
}

/**
 * Run one request end to end. Idempotent: a retried or recovered run
 * resumes, keeping candidates that already passed; finished requests and
 * requests another live run holds are left alone. After MAX_REQUEST_ATTEMPTS
 * runs that died part way (timeouts, crashes), it fails with a refund.
 */
export async function runRequest(requestId: string): Promise<void> {
  const req = await claimRequest(requestId);
  if (!req) return;
  // Each claim bumps `attempts`, so it identifies this run: renewing and releasing only touch our own lease,
  // never one a newer run took after ours lapsed.
  const ours = and(eq(requests.id, requestId), eq(requests.attempts, req.attempts));
  // Losing the lease also cancels this run's in-flight model calls, so a stale run stops spending at once.
  const lease = { lost: false, stop: new AbortController() };
  const renew = setInterval(() => {
    getDb()
      .update(requests)
      .set({ leaseUntil: sql`now() + make_interval(secs => ${LEASE_SECONDS})` })
      .where(and(ours, notInArray(requests.status, TERMINAL_STATUSES)))
      .returning({ id: requests.id })
      .then((rows) => {
        // Taken over (or finished): the run stops at its next step instead of writing.
        if (!rows.length) {
          lease.lost = true;
          lease.stop.abort(new LeaseLostError(requestId));
        }
      })
      .catch((err) => console.error(`[pipeline] lease renewal failed for ${requestId}`, err));
  }, LEASE_RENEW_MS);
  renew.unref?.();
  try {
    if (req.attempts > env().MAX_REQUEST_ATTEMPTS) {
      await finish(
        req,
        "failed",
        "We couldn't finish making your photos, so your credit was refunded. Please try again.",
        `Gave up after ${req.attempts - 1} interrupted runs`,
      );
      return;
    }
    await runClaimed(req, lease);
  } finally {
    clearInterval(renew);
    await getDb()
      .update(requests)
      .set({ leaseUntil: null })
      .where(ours)
      .catch((err) => console.error(`[pipeline] lease release failed for ${requestId}`, err));
  }
}

async function runClaimed(req: RequestRow, lease: { lost: boolean; stop: AbortController }): Promise<void> {
  const requestId = req.id;
  const db = getDb();
  const defaults = pipelineSettings();
  // The pass mark the request was made with (the user's own or the default then); older rows use today's default.
  const settings = { ...defaults, likenessThreshold: req.likenessThreshold ?? defaults.likenessThreshold };
  const storage = getStorage();
  await db
    .update(candidates)
    .set({ status: "error", error: "interrupted" })
    .where(and(eq(candidates.requestId, requestId), inArray(candidates.status, ["generating", "scoring"])));

  try {
    await update(req, { status: "writing_prompt", startedAt: req.startedAt ?? new Date() });
    const user = await getUser(req.userId);
    if (user.status !== "active") return finish(req, "failed", "Your account isn't active.");
    const selfie = await loadSelfie(req.userId);

    const scenePart = await prepareScene(req, { requestId });
    if ("refused" in scenePart) {
      await finish(req, "refused", scenePart.refused);
      await db.insert(flags).values({
        objectType: "request",
        objectId: req.id,
        userId: req.userId,
        reason: "prompt_refused",
        source: "auto",
        details: { userText: req.userText, refineText: req.refineText, message: scenePart.refused },
      });
      return;
    }
    await update(req, { scene: scenePart.scene, prompt: scenePart.prompt, status: "generating" });
    const prepared: Prepared = { ...scenePart, ...(await prepareInputs(req, selfie, settings)) };

    const model = getModel(req.model);
    // Admins can compare models side by side (COMPARE_MODELS); everyone else gets the request's model.
    const compare = user.role === "admin" ? compareModelKeys().map(getModel) : [];
    const models = compare.length ? compare : [model];
    const passedCount = async () =>
      (
        (await db
          .select({ n: sql<number>`count(*)::int` })
          .from(candidates)
          .where(and(eq(candidates.requestId, req.id), eq(candidates.passed, true)))) as [{ n: number }]
      )[0].n;
    let batch = req.batches;
    while ((await passedCount()) < settings.resultsPerRequest && batch < settings.maxBatches) {
      batch++;
      await update(req, { batches: batch, status: batch === 1 ? "generating" : "checking", statusDetail: `batch ${batch}` });
      await runBatch(req, batch, models, prepared, selfie, settings, lease.stop.signal);
    }

    // Spec step 6: the best passing candidates, at most four.
    await update(req, { status: "finishing" });
    const chosen = await db
      .select()
      .from(candidates)
      .where(and(eq(candidates.requestId, req.id), eq(candidates.passed, true)))
      .orderBy(desc(candidates.rankScore))
      .limit(settings.resultsPerRequest);
    const already = await db.select({ candidateId: results.candidateId }).from(results).where(eq(results.requestId, req.id));
    let delivered = already.length;
    for (const c of chosen) {
      if (lease.lost) throw new LeaseLostError(req.id);
      if (already.some((a) => a.candidateId === c.id) || !c.imageKey) continue;
      const base = await storage.get(c.imageKey);
      const { image, harmonized } = await harmonizeChosen(req, base, model, prepared, selfie, settings, c.id);
      if (harmonized) await db.update(candidates).set({ harmonized: true }).where(eq(candidates.id, c.id));
      const providerAsset = c.rawKey
        ? { data: await storage.get(c.rawKey), mimeType: c.rawKey.endsWith(".png") ? "image/png" : "image/jpeg" }
        : undefined;
      const r = await deliverResult({
        userId: req.userId,
        requestId: req.id,
        runAttempts: req.attempts,
        candidateId: c.id,
        rank: delivered + 1,
        image,
        mode: req.mode,
        modelLabel: getModel(c.model).label,
        providerAsset,
      });
      if (!r) continue;
      delivered++;
      if (delivered === 1) await update(req, { firstResultAt: new Date() });
    }

    // Count what's actually stored: a racing run may have delivered too.
    delivered = (
      (await db.select({ n: sql<number>`count(*)::int` }).from(results).where(eq(results.requestId, req.id))) as [{ n: number }]
    )[0].n;
    await flagSafetyFailures(req);
    const passMarkNote = await passMarkHint(req, settings.likenessThreshold);
    const [{ total }] = (await db
      .select({ total: sql<string>`coalesce(sum(${modelCalls.costUsd}), 0)::text` })
      .from(modelCalls)
      .where(eq(modelCalls.requestId, req.id))) as [{ total: string }];

    if (delivered === 0) {
      await finish(
        req,
        "failed",
        passMarkNote?.all
          ? `None of the versions matched your face closely enough, so your credit was refunded. ${passMarkNote.text}`
          : `None of the versions passed our quality and safety checks, so your credit was refunded. Try a different photo or scene.${passMarkNote ? ` ${passMarkNote.text}` : ""}`,
        undefined,
        { costUsd: total },
      );
      return;
    }
    const complete = delivered >= settings.resultsPerRequest;
    await update(req, {
      status: complete ? "complete" : "partial",
      note: complete
        ? null
        : `Only ${delivered} of ${settings.resultsPerRequest} versions passed our quality and safety checks.${passMarkNote ? ` ${passMarkNote.text}` : ""}`,
      completedAt: new Date(),
      costUsd: total,
      statusDetail: null,
    });
    await recordEvent(req.userId, "request_completed", { requestId: req.id, delivered, batches: batch, costUsd: Number(total) });
  } catch (err) {
    if (err instanceof LeaseLostError) {
      console.warn(`[pipeline] ${err.message}; stopping this run`);
      return;
    }
    console.error(`[pipeline] request ${requestId} failed`, err);
    const message = err instanceof UserError ? err.message : "Something went wrong making your photos. Your credit was refunded.";
    await finish(req, "failed", message, (err as Error).stack ?? String(err));
  }
}
