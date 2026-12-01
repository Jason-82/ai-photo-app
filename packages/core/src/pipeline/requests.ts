import { and, asc, desc, eq, gte, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { EXPRESSION_KEYS, FRAMING_KEYS, grainByDefault, MAX_COMPANION_DESCRIPTION, PHOTO_STYLE_KEYS } from "../content/photo-options";
import {
  COMPANION_AGES,
  COMPANION_BACKGROUNDS,
  COMPANION_GENDERS,
  COMPANION_MOODS,
  MAX_COMPANIONS,
  OUTFITS,
} from "../content/prompt-template";
import { checkText } from "../content/rules";
import { spendCredits } from "../credits/ledger";
import { getDb } from "../db/client";
import { type CompanionSettings, candidates, contentRules, presets, type RequestStatus, requests, results, uploads } from "../db/schema";
import { env } from "../env";
import { NotFoundError, UserError } from "../errors";
import { recordEvent } from "../events";
import { ASPECTS } from "../images/process";
import { dispatch } from "../jobs";
import { primaryModel } from "../models/catalog";
import { QUEUES } from "../queue";
import { getStorage } from "../storage";
import { assertActive, getUser } from "../users";
import { MAX_PHOTOS_PER_REQUEST } from "./limits";
import { passMarkFor } from "./settings";

export const TERMINAL_STATUSES: RequestStatus[] = ["complete", "partial", "failed", "refused"];

export { MAX_PHOTOS_PER_REQUEST };

export const CompanionSchema = z.object({
  count: z.number().int().min(0).max(MAX_COMPANIONS),
  ages: z.enum(COMPANION_AGES).default("20s to 30s"),
  genders: z.enum(COMPANION_GENDERS).default("natural mix"),
  backgrounds: z.enum(COMPANION_BACKGROUNDS).default("natural mix"),
  mood: z.enum(COMPANION_MOODS).default("smiling"),
  placement: z.enum(["beside", "around", "background"]).default("beside"),
  /** Optional words for who the companions are; empty means the app picks distinct people. */
  description: z.string().trim().max(MAX_COMPANION_DESCRIPTION).optional(),
});

export const CreateRequestSchema = z
  .object({
    uploadIds: z.array(z.string().uuid()).min(1).max(MAX_PHOTOS_PER_REQUEST),
    presetId: z.string().max(64).optional().nullable(),
    userText: z.string().trim().max(400).optional().nullable(),
    mode: z.enum(["exact", "reimagine"]),
    companions: CompanionSchema.default({
      count: 0,
      ages: "20s to 30s",
      genders: "natural mix",
      backgrounds: "natural mix",
      mood: "smiling",
      placement: "beside",
    }),
    outfit: z.enum(Object.keys(OUTFITS) as [keyof typeof OUTFITS, ...(keyof typeof OUTFITS)[]]).default("keep"),
    aspect: z.enum(ASPECTS as [string, ...string[]]).default("4:5"),
    style: z.enum(PHOTO_STYLE_KEYS).default("auto"),
    framing: z.enum(FRAMING_KEYS).default("mix"),
    expression: z.enum(EXPRESSION_KEYS).default("mix"),
    /** Defaults to the style's own (on for the film looks). */
    grain: z.boolean().optional(),
  })
  .refine((v) => Boolean(v.presetId) || Boolean(v.userText?.trim()), { message: "Pick a scene or describe one." });

export type CreateRequestInput = z.input<typeof CreateRequestSchema>;

async function extraRules() {
  return getDb().select().from(contentRules).where(eq(contentRules.active, true));
}

/** Deterministic text rules on everything typed; throws a UserError before any credit is spent. */
export async function assertTextAllowed(...texts: (string | null | undefined)[]): Promise<void> {
  const extra = await extraRules();
  for (const t of texts) {
    const hits = checkText(t, extra);
    if (hits.length) throw new UserError("content_rules", hits[0]!.message, 422, { categories: hits.map((h) => h.category) });
  }
}

async function assertWithinLimits(userId: string): Promise<void> {
  const db = getDb();
  const [active] = (await db
    .select({ n: sql<number>`count(*)::int` })
    .from(requests)
    .where(and(eq(requests.userId, userId), notInArray(requests.status, TERMINAL_STATUSES)))) as [{ n: number }];
  if (active.n >= env().MAX_ACTIVE_REQUESTS_PER_USER) {
    throw new UserError("too_many_active", "You already have photos being made. Wait for them to finish.", 429);
  }
  const [today] = (await db
    .select({ n: sql<number>`count(*)::int` })
    .from(requests)
    .where(and(eq(requests.userId, userId), gte(requests.createdAt, sql`now() - interval '1 day'`)))) as [{ n: number }];
  if (today.n >= env().DAILY_REQUEST_LIMIT) throw new UserError("daily_limit", "You've reached today's limit. Try again tomorrow.", 429);
}

async function loadUsableUploads(userId: string, ids: string[]) {
  const rows = await getDb()
    .select()
    .from(uploads)
    .where(and(eq(uploads.userId, userId), inArray(uploads.id, ids), eq(uploads.status, "accepted"), isNull(uploads.deletedAt)));
  if (rows.length !== new Set(ids).size)
    throw new UserError("bad_uploads", "One of those photos is no longer available. Upload it again.", 422);
  return rows;
}

/** POST /api/requests: one row per Generate tap. Charges a credit atomically with the insert. */
export async function createRequest(userId: string, raw: unknown, opts: { enqueue?: boolean } = {}) {
  const input = CreateRequestSchema.parse(raw);
  const user = await getUser(userId);
  assertActive(user);
  await assertTextAllowed(input.userText, input.companions.description);
  if (input.presetId) {
    const [p] = await getDb()
      .select()
      .from(presets)
      .where(and(eq(presets.id, input.presetId), eq(presets.active, true)));
    if (!p) throw new UserError("bad_preset", "That scene isn't available.", 422);
  }
  const ups = await loadUsableUploads(userId, input.uploadIds);
  if (input.mode === "exact" && !ups.some((u) => u.cutoutStatus !== "failed")) {
    throw new UserError("no_cutout", "We couldn't cut you out of these photos cleanly. Try Reimagine or another photo.", 422);
  }
  await assertWithinLimits(userId);
  const cost = env().REQUEST_CREDIT_COST;
  const model = primaryModel();
  const resolution = input.companions.count >= 4 && env().DEFAULT_RESOLUTION === "1K" ? "2K" : env().DEFAULT_RESOLUTION;

  const request = await getDb().transaction(async (tx) => {
    const [row] = await tx
      .insert(requests)
      .values({
        userId,
        kind: "generate",
        uploadIds: input.uploadIds,
        scenePreset: input.presetId ?? null,
        userText: input.userText?.trim() || null,
        mode: input.mode,
        // An empty description means "pick the companions for me".
        companions: { ...input.companions, description: input.companions.description || undefined } as CompanionSettings,
        outfit: input.mode === "exact" ? "keep" : input.outfit,
        aspect: input.aspect,
        style: input.style,
        // Keep me exact keeps the user's own pose and face, so its framing and expression aren't used.
        framing: input.framing,
        expression: input.expression,
        grain: input.grain ?? grainByDefault(input.style),
        resolution,
        model: model.key,
        likenessThreshold: passMarkFor(user),
        creditsCharged: cost,
      })
      .returning();
    await spendCredits(tx, userId, cost, "request", row!.id);
    return row!;
  });
  if (opts.enqueue !== false) await dispatch({ name: QUEUES.requestRun, data: { requestId: request.id } });
  await recordEvent(userId, "request_created", {
    requestId: request.id,
    mode: input.mode,
    preset: input.presetId,
    companions: input.companions.count,
    freeText: Boolean(input.userText),
  });
  return request;
}

export const RefineSchema = z.object({ resultId: z.string().uuid(), text: z.string().trim().min(2).max(300) });

/** POST /api/requests/{id}/refine: the chosen result becomes the new base; steps 4-6 repeat. */
export async function createRefinement(userId: string, parentRequestId: string, raw: unknown) {
  const input = RefineSchema.parse(raw);
  const user = await getUser(userId);
  assertActive(user);
  const db = getDb();
  const [parent] = await db
    .select()
    .from(requests)
    .where(and(eq(requests.id, parentRequestId), eq(requests.userId, userId)));
  if (!parent) throw new NotFoundError("Request not found");
  const [base] = await db
    .select()
    .from(results)
    .where(and(eq(results.id, input.resultId), eq(results.userId, userId), isNull(results.deletedAt)));
  if (!base) throw new NotFoundError("That photo is no longer available");
  await assertTextAllowed(input.text);
  await loadUsableUploads(userId, parent.uploadIds);
  await assertWithinLimits(userId);
  const cost = env().REFINE_CREDIT_COST;
  const request = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(requests)
      .values({
        userId,
        kind: "refine",
        parentRequestId: parent.id,
        baseResultId: base.id,
        refineText: input.text,
        uploadIds: parent.uploadIds,
        scenePreset: parent.scenePreset,
        userText: parent.userText,
        scene: parent.scene,
        mode: parent.mode,
        companions: parent.companions,
        outfit: parent.outfit,
        aspect: parent.aspect,
        // The refined picture keeps its look: the same style (black and white stays so) and grain.
        style: parent.style,
        framing: parent.framing,
        expression: parent.expression,
        grain: parent.grain,
        resolution: parent.resolution,
        model: primaryModel().key,
        likenessThreshold: passMarkFor(user),
        creditsCharged: cost,
      })
      .returning();
    if (cost > 0) await spendCredits(tx, userId, cost, "refine", row!.id);
    return row!;
  });
  await dispatch({ name: QUEUES.requestRun, data: { requestId: request.id } });
  await recordEvent(userId, "refine_created", { requestId: request.id, parentRequestId: parent.id });
  return request;
}

/** GET /api/requests/{id}: status, progress and (signed) results. */
export async function getRequestView(userId: string, requestId: string) {
  const db = getDb();
  const [req] = await db
    .select()
    .from(requests)
    .where(and(eq(requests.id, requestId), eq(requests.userId, userId)));
  if (!req) throw new NotFoundError("Request not found");
  const cands = await db
    .select({ status: candidates.status, batch: candidates.batch })
    .from(candidates)
    .where(eq(candidates.requestId, requestId));
  const res = await db
    .select()
    .from(results)
    .where(and(eq(results.requestId, requestId), isNull(results.deletedAt)))
    .orderBy(asc(results.rank));
  const storage = getStorage();
  return {
    id: req.id,
    kind: req.kind,
    status: req.status,
    note: req.note,
    mode: req.mode,
    aspect: req.aspect,
    scenePreset: req.scenePreset,
    userText: req.userText,
    refineText: req.refineText,
    parentRequestId: req.parentRequestId,
    createdAt: req.createdAt,
    completedAt: req.completedAt,
    progress: {
      batches: req.batches,
      generated: cands.filter((c) => c.status !== "generating").length,
      passed: cands.filter((c) => c.status === "passed").length,
      total: cands.length,
    },
    results: await Promise.all(
      res.map(async (r) => ({
        id: r.id,
        rank: r.rank,
        width: r.width,
        height: r.height,
        favorited: r.favorited,
        /** Whether this photo's files carry Content Credentials. */
        labeled: Boolean(r.c2paManifestId),
        previewUrl: await storage.signedUrl(r.previewKey),
      })),
    ),
  };
}

export async function listRecentRequests(userId: string, limit = 20) {
  return getDb().select().from(requests).where(eq(requests.userId, userId)).orderBy(desc(requests.createdAt)).limit(limit);
}
