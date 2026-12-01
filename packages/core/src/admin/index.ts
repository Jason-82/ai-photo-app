import { and, desc, eq, gte, ilike, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { requestAccountDeletion } from "../account";
import { grantCredits } from "../credits/ledger";
import { getDb } from "../db/client";
import {
  candidates,
  contentRules,
  creditPacks,
  flags,
  modelCalls,
  presets,
  requests,
  resultFeedback,
  results,
  uploads,
  users,
  verifications,
} from "../db/schema";
import { NotFoundError, UserError } from "../errors";
import { audit } from "../events";
import { modelLabel } from "../models/catalog";
import { defaultPassMark } from "../pipeline/settings";
import { getStorage } from "../storage";

/* --------------------------- metrics and costs --------------------------- */

export async function metrics(days = 7) {
  const db = getDb();
  const since = sql`now() - (${days}::int * interval '1 day')`;
  const one = async <T>(q: Promise<T[]>): Promise<T> => (await q)[0]!;
  const [reqStats, latency, cost, byModel, checkFails, gateB, notMe, users7, revenue] = await Promise.all([
    db.execute(sql`select status, count(*)::int as n from ${requests} where created_at >= ${since} group by status`),
    one(
      db
        .execute(sql`select
        percentile_cont(0.5) within group (order by extract(epoch from (first_result_at - created_at))) as p50,
        percentile_cont(0.9) within group (order by extract(epoch from (first_result_at - created_at))) as p90,
        avg(case when first_result_at - created_at <= interval '45 seconds' then 1.0 else 0.0 end) as within45
        from ${requests} where created_at >= ${since} and first_result_at is not null`)
        .then((r) => r.rows as { p50: number | null; p90: number | null; within45: number | null }[]),
    ),
    one(
      db
        .execute(sql`select coalesce(sum(cost_usd),0)::float as total, coalesce(avg(cost_usd),0)::float as per_request, coalesce(avg(batches),0)::float as batches
        from ${requests} where created_at >= ${since} and status in ('complete','partial','failed')`)
        .then((r) => r.rows as { total: number; per_request: number; batches: number }[]),
    ),
    db.execute(sql`select provider, model, operation, count(*)::int as calls, coalesce(sum(cost_usd),0)::float as cost,
        percentile_cont(0.5) within group (order by latency_ms) as p50_ms,
        percentile_cont(0.9) within group (order by latency_ms) as p90_ms,
        sum(case when status <> 'ok' then 1 else 0 end)::int as errors
      from model_calls where created_at >= ${since} group by provider, model, operation order by cost desc`),
    db.execute(sql`select reason, count(*)::int as n from ${candidates}, unnest(fail_reasons) as reason
      where created_at >= ${since} group by reason order by n desc`),
    one(
      db
        .execute(sql`select count(distinct r.id)::int as delivered_requests,
          count(distinct case when res.first_downloaded_at is not null then r.id end)::int as downloaded_requests
        from ${requests} r join ${results} res on res.request_id = r.id where r.created_at >= ${since}`)
        .then((x) => x.rows as { delivered_requests: number; downloaded_requests: number }[]),
    ),
    one(
      db
        .execute(sql`select count(*)::int as results,
          (select count(*)::int from ${resultFeedback} f join ${results} r2 on r2.id = f.result_id where f.kind = 'not_me' and r2.created_at >= ${since}) as not_me
        from ${results} where created_at >= ${since}`)
        .then((x) => x.rows as { results: number; not_me: number }[]),
    ),
    one(
      db
        .execute(sql`select count(*)::int as total,
          count(*) filter (where status = 'active')::int as active,
          count(*) filter (where created_at >= ${since})::int as new_users,
          count(*) filter (where credits >= 0 and id in (select user_id from credit_ledger where reason = 'purchase'))::int as buyers
        from ${users}`)
        .then((x) => x.rows as { total: number; active: number; new_users: number; buyers: number }[]),
    ),
    one(
      db
        .execute(sql`select coalesce(sum((props->>'amountCents')::int),0)::int as cents, count(*)::int as purchases
        from events where name = 'credits_purchased' and created_at >= ${since}`)
        .then((x) => x.rows as { cents: number; purchases: number }[]),
    ),
  ]);
  const candidateTotals = await one(
    db
      .execute(
        sql`select count(*)::int as total, count(*) filter (where passed)::int as passed from ${candidates} where created_at >= ${since}`,
      )
      .then((x) => x.rows as { total: number; passed: number }[]),
  );
  return {
    days,
    requests: reqStats.rows as { status: string; n: number }[],
    latency,
    cost,
    byModel: byModel.rows as {
      provider: string;
      model: string;
      operation: string;
      calls: number;
      cost: number;
      p50_ms: number;
      p90_ms: number;
      errors: number;
    }[],
    failReasons: checkFails.rows as { reason: string; n: number }[],
    candidates: { ...candidateTotals, passRate: candidateTotals.total ? candidateTotals.passed / candidateTotals.total : null },
    gateB: {
      downloadRate: gateB.delivered_requests ? gateB.downloaded_requests / gateB.delivered_requests : null,
      notMeRate: notMe.results ? notMe.not_me / notMe.results : null,
      ...gateB,
      ...notMe,
    },
    users: users7,
    revenue,
  };
}

/* --------------------------- flagged-image review --------------------------- */

export async function listFlags(status: "open" | "cleared" | "actioned" = "open") {
  return getDb().select().from(flags).where(eq(flags.status, status)).orderBy(desc(flags.createdAt)).limit(200);
}

export async function reviewFlag(
  flagId: string,
  adminId: string,
  outcome: "cleared" | "actioned",
  note?: string | null,
  ip?: string | null,
) {
  const [f] = await getDb()
    .update(flags)
    .set({ status: outcome, reviewedBy: adminId, reviewedAt: new Date(), reviewNote: note ?? null })
    .where(eq(flags.id, flagId))
    .returning();
  if (!f) throw new NotFoundError("Flag not found");
  await audit(adminId, `flag_${outcome}`, { type: "flag", id: flagId }, { note }, ip);
}

/** Images an admin may look at for a flag. Each view is audit-logged by the caller (see viewImageUrl). */
export async function flagImages(flagId: string) {
  const db = getDb();
  const [f] = await db.select().from(flags).where(eq(flags.id, flagId));
  if (!f) throw new NotFoundError("Flag not found");
  if (f.objectType === "request") {
    const ids = ((f.details?.candidateIds as string[] | undefined) ?? []).slice(0, 12);
    const rows = ids.length ? await db.select().from(candidates).where(inArray(candidates.id, ids)) : [];
    return {
      flag: f,
      images: rows.map((c) => ({ kind: "candidate" as const, id: c.id, reasons: c.failReasons, available: Boolean(c.imageKey) })),
    };
  }
  if (f.objectType === "upload") {
    const [u] = await db.select().from(uploads).where(eq(uploads.id, f.objectId));
    return {
      flag: f,
      images: u ? [{ kind: "upload" as const, id: u.id, reasons: [u.rejectionReason ?? f.reason], available: Boolean(u.imageKey) }] : [],
    };
  }
  if (f.objectType === "result") {
    const [r] = await db.select().from(results).where(eq(results.id, f.objectId));
    return { flag: f, images: r ? [{ kind: "result" as const, id: r.id, reasons: [f.reason], available: !r.deletedAt }] : [] };
  }
  if (f.objectType === "verification") {
    const [v] = await db.select().from(verifications).where(eq(verifications.id, f.objectId));
    return {
      flag: f,
      images: v ? [{ kind: "verification" as const, id: v.id, reasons: [f.reason], available: Boolean(v.selfieKey) }] : [],
    };
  }
  return { flag: f, images: [] };
}

/** Short-lived URL for a staff view of a user image. Every call writes an audit entry. */
export async function viewImageUrl(
  adminId: string,
  kind: "candidate" | "upload" | "result" | "verification",
  id: string,
  ip?: string | null,
): Promise<string> {
  const db = getDb();
  let key: string | null | undefined;
  if (kind === "candidate") key = (await db.select({ k: candidates.imageKey }).from(candidates).where(eq(candidates.id, id)))[0]?.k;
  if (kind === "upload") key = (await db.select({ k: uploads.imageKey }).from(uploads).where(eq(uploads.id, id)))[0]?.k;
  if (kind === "result") key = (await db.select({ k: results.previewKey }).from(results).where(eq(results.id, id)))[0]?.k;
  if (kind === "verification")
    key = (await db.select({ k: verifications.selfieKey }).from(verifications).where(eq(verifications.id, id)))[0]?.k;
  if (!key) throw new NotFoundError("Image no longer stored (it may have passed its retention window).");
  await audit(adminId, "view_user_image", { type: kind, id }, undefined, ip);
  return getStorage().signedUrl(key, { expiresInSeconds: 120 });
}

/**
 * A small JPEG of a user image for staff review screens, audit-logged like viewImageUrl.
 * Full-size candidates are 2K PNGs, too heavy to show a dozen at once.
 */
export async function viewImageThumb(
  adminId: string,
  kind: "candidate" | "upload" | "result" | "verification",
  id: string,
  ip?: string | null,
  edge = 640,
): Promise<Buffer> {
  const db = getDb();
  let key: string | null | undefined;
  if (kind === "candidate") key = (await db.select({ k: candidates.imageKey }).from(candidates).where(eq(candidates.id, id)))[0]?.k;
  if (kind === "upload") key = (await db.select({ k: uploads.imageKey }).from(uploads).where(eq(uploads.id, id)))[0]?.k;
  if (kind === "result") key = (await db.select({ k: results.previewKey }).from(results).where(eq(results.id, id)))[0]?.k;
  if (kind === "verification")
    key = (await db.select({ k: verifications.selfieKey }).from(verifications).where(eq(verifications.id, id)))[0]?.k;
  if (!key) throw new NotFoundError("Image no longer stored (it may have passed its retention window).");
  await audit(adminId, "view_user_image", { type: kind, id }, undefined, ip);
  const sharp = (await import("sharp")).default;
  return sharp(await getStorage().get(key))
    .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 82 })
    .toBuffer();
}

/* ----------------------------- face check review ----------------------------- */

/**
 * Every picture a request made, shown or held back, with its face score, the
 * model that made it and why it failed: for checking the face match pass mark
 * by eye (the Face Check Spec's calibration) and seeing which model ran.
 */
export async function candidateReview(requestId: string) {
  const db = getDb();
  const [req] = await db
    .select({
      id: requests.id,
      status: requests.status,
      model: requests.model,
      likenessThreshold: requests.likenessThreshold,
      costUsd: requests.costUsd,
      error: requests.error,
    })
    .from(requests)
    .where(eq(requests.id, requestId));
  if (!req) return null;
  const [rows, delivered, checkedBy] = await Promise.all([
    db
      .select({
        id: candidates.id,
        batch: candidates.batch,
        idx: candidates.idx,
        status: candidates.status,
        passed: candidates.passed,
        model: candidates.model,
        moment: candidates.moment,
        likenessScore: candidates.likenessScore,
        quality: candidates.quality,
        cloneMaxScore: candidates.cloneMaxScore,
        failReasons: candidates.failReasons,
        error: candidates.error,
        costUsd: candidates.costUsd,
        harmonized: candidates.harmonized,
        imageKey: candidates.imageKey,
        imagesPurgedAt: candidates.imagesPurgedAt,
      })
      .from(candidates)
      .where(eq(candidates.requestId, requestId))
      .orderBy(candidates.batch, candidates.idx),
    db.select({ candidateId: results.candidateId, id: results.id }).from(results).where(eq(results.requestId, requestId)),
    // Which face service actually scored this request (the setting may have changed since).
    db
      .selectDistinct({ provider: modelCalls.provider })
      .from(modelCalls)
      .where(and(eq(modelCalls.requestId, requestId), eq(modelCalls.operation, "compare_faces"))),
  ]);
  const shown = new Map(delivered.map((d) => [d.candidateId, d.id]));
  return {
    request: { ...req, modelLabel: modelLabel(req.model) },
    passMark: req.likenessThreshold ?? defaultPassMark(),
    checkedBy: checkedBy.map((c) => c.provider),
    candidates: rows.map(({ imageKey, imagesPurgedAt, quality, ...c }) => ({
      ...c,
      // The judge's realism score (0 to 10), which counts half of the order the best 4 are picked in.
      realism: quality?.realism ?? null,
      modelLabel: modelLabel(c.model),
      delivered: shown.has(c.id),
      resultId: shown.get(c.id) ?? null,
      imageAvailable: Boolean(imageKey && !imagesPurgedAt),
      purged: Boolean(imagesPurgedAt),
    })),
  };
}

/* --------------------------- user actions --------------------------- */

export async function searchUsers(q: string) {
  const db = getDb();
  const where = q ? ilike(users.email, `%${q.replace(/[%_]/g, "")}%`) : undefined;
  return db.select().from(users).where(where).orderBy(desc(users.createdAt)).limit(50);
}

export async function userDetail(userId: string) {
  const db = getDb();
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) throw new NotFoundError("User not found");
  const [reqs, userFlags, ver] = await Promise.all([
    db.select().from(requests).where(eq(requests.userId, userId)).orderBy(desc(requests.createdAt)).limit(25),
    db.select().from(flags).where(eq(flags.userId, userId)).orderBy(desc(flags.createdAt)).limit(25),
    db.select().from(verifications).where(eq(verifications.userId, userId)).orderBy(desc(verifications.createdAt)).limit(5),
  ]);
  return { user: u, requests: reqs, flags: userFlags, verifications: ver };
}

export const UserActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("suspend"), reason: z.string().min(3).max(500) }),
  z.object({ action: z.literal("ban"), reason: z.string().min(3).max(500) }),
  z.object({ action: z.literal("reinstate") }),
  z.object({
    action: z.literal("adjust_credits"),
    delta: z
      .number()
      .int()
      .min(-1000)
      .max(1000)
      .refine((n) => n !== 0),
    note: z.string().min(3).max(300),
  }),
  z.object({ action: z.literal("require_reverify") }),
  z.object({ action: z.literal("make_admin") }),
  z.object({ action: z.literal("delete_account") }),
]);

export async function userAction(adminId: string, userId: string, raw: unknown, ip?: string | null) {
  const input = UserActionSchema.parse(raw);
  const db = getDb();
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) throw new NotFoundError("User not found");
  switch (input.action) {
    case "suspend":
    case "ban":
      await db
        .update(users)
        .set({ status: input.action === "ban" ? "banned" : "suspended", statusReason: input.reason })
        .where(eq(users.id, userId));
      break;
    case "reinstate":
      await db.update(users).set({ status: "active", statusReason: null }).where(eq(users.id, userId));
      break;
    case "adjust_credits":
      await db.transaction(async (tx) => {
        if (input.delta > 0) await grantCredits(tx, userId, input.delta, "admin_adjust", { note: input.note });
        else {
          const take = Math.min(-input.delta, u.credits);
          if (take === 0) throw new UserError("no_credits", "The user has no credits to remove.");
          await tx.execute(sql`update users set credits = credits - ${take} where id = ${userId}`);
          await tx.execute(
            sql`insert into credit_ledger (user_id, delta, balance_after, reason, note) values (${userId}, ${-take}, ${u.credits - take}, 'admin_adjust', ${input.note})`,
          );
        }
      });
      break;
    case "require_reverify":
      await db
        .update(verifications)
        .set({ status: "superseded" })
        .where(and(eq(verifications.userId, userId), eq(verifications.status, "passed")));
      await db.update(users).set({ status: "onboarding" }).where(eq(users.id, userId));
      break;
    case "make_admin":
      await db.update(users).set({ role: "admin" }).where(eq(users.id, userId));
      break;
    case "delete_account":
      await requestAccountDeletion(userId);
      break;
  }
  await audit(adminId, `user_${input.action}`, { type: "user", id: userId }, input, ip);
}

/* --------------------------- owner settings: presets, packs, rules --------------------------- */

export const PresetSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{2,48}$/),
  name: z.string().min(2).max(60),
  description: z.string().min(2).max(120),
  scene: z.string().min(10).max(400),
  timeOfDay: z.string().min(2).max(60),
  lighting: z.string().min(2).max(120),
  cameraStyle: z.string().min(2).max(80),
  tags: z.array(z.enum(["beach", "pool", "water", "snow", "mountain", "city", "night", "indoor", "nature", "desert", "boat"])).default([]),
  gradient: z
    .array(z.string().regex(/^#[0-9a-fA-F]{6}$/))
    .length(2)
    .default(["#7aa7c7", "#e9d8a6"]),
  sortOrder: z.number().int().default(100),
  active: z.boolean().default(true),
});

export async function upsertPreset(adminId: string, raw: unknown) {
  const p = PresetSchema.parse(raw);
  await getDb().insert(presets).values(p).onConflictDoUpdate({ target: presets.id, set: p });
  await audit(adminId, "preset_saved", { type: "preset", id: p.id });
}

export const PackSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{2,32}$/),
  name: z.string().min(2).max(40),
  credits: z.number().int().min(1).max(10000),
  priceCents: z.number().int().min(50),
  stripePriceId: z.string().optional().nullable(),
  badge: z.string().max(24).optional().nullable(),
  active: z.boolean().default(true),
  sortOrder: z.number().int().default(10),
});

export async function upsertPack(adminId: string, raw: unknown) {
  const p = PackSchema.parse(raw);
  await getDb().insert(creditPacks).values(p).onConflictDoUpdate({ target: creditPacks.id, set: p });
  await audit(adminId, "pack_saved", { type: "pack", id: p.id });
}

export const RuleSchema = z.object({
  pattern: z.string().min(2).max(200),
  isRegex: z.boolean().default(false),
  category: z.string().min(2).max(40),
  message: z.string().max(200).optional().nullable(),
});

export async function addContentRule(adminId: string, raw: unknown) {
  const r = RuleSchema.parse(raw);
  if (r.isRegex) {
    try {
      new RegExp(r.pattern, "i");
    } catch {
      throw new UserError("bad_regex", "That pattern isn't a valid regular expression.");
    }
  }
  const [row] = await getDb()
    .insert(contentRules)
    .values({ ...r, createdBy: adminId })
    .returning();
  await audit(adminId, "content_rule_added", { type: "content_rule", id: row!.id }, r);
}

export async function removeContentRule(adminId: string, id: string) {
  await getDb().update(contentRules).set({ active: false }).where(eq(contentRules.id, id));
  await audit(adminId, "content_rule_removed", { type: "content_rule", id });
}

export async function listContentRules() {
  return getDb().select().from(contentRules).where(eq(contentRules.active, true)).orderBy(desc(contentRules.createdAt));
}

export async function recentRequestsForAdmin(sinceDays = 1) {
  return getDb()
    .select()
    .from(requests)
    .where(gte(requests.createdAt, sql`now() - (${sinceDays}::int * interval '1 day')`))
    .orderBy(desc(requests.createdAt))
    .limit(100);
}
