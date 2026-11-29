import { randomInt } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../db/client";
import { flags, imageHashes, requests, results, type TakedownStatus, takedownRequests, users } from "../db/schema";
import { getEmail, templates } from "../email";
import { env } from "../env";
import { NotFoundError, UserError } from "../errors";
import { audit } from "../events";
import { phash } from "../images/phash";
import { normalizePhoto } from "../images/process";
import { readLabel } from "../labeler/c2pa";
import { readInvisibleWatermark } from "../labeler/watermark";
import { getStorage, keys } from "../storage";

export const TakedownSchema = z.object({
  requesterName: z.string().trim().min(2).max(120),
  requesterContact: z.string().trim().email().max(200),
  relationship: z.enum(["self", "representative", "other"]),
  imageRef: z.string().trim().max(2000).optional().nullable(),
  description: z.string().trim().min(10).max(4000),
  attest: z.literal(true, { message: "Please confirm the statement." }),
});

function newNumber(): string {
  const d = new Date();
  const ymd = `${String(d.getUTCFullYear()).slice(2)}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const suffix = Array.from({ length: 5 }, () => alphabet[randomInt(alphabet.length)]).join("");
  return `TD-${ymd}-${suffix}`;
}

/**
 * Find results matching an image a requester sent: our C2PA reference if the
 * metadata survived, the invisible watermark if enabled, otherwise the
 * perceptual hash (finds screenshots and re-saves).
 */
export async function matchEvidence(image: Buffer): Promise<{ ids: string[]; method: string | null; hash: string }> {
  const db = getDb();
  const hash = await phash(image);
  const label = await readLabel(image);
  if (label.resultRef) {
    const r = await db.select({ id: results.id }).from(results).where(sql`${results.id}::text = ${label.resultRef}`);
    if (r.length) return { ids: r.map((x) => x.id), method: "c2pa", hash };
  }
  const wm = await readInvisibleWatermark(image);
  if (wm) {
    const r = await db
      .select({ id: results.id })
      .from(results)
      .where(sql`${results.id}::text like ${`${wm}%`}`);
    if (r.length) return { ids: r.map((x) => x.id), method: "watermark", hash };
  }
  const near = await db
    .select({ id: results.id })
    .from(results)
    .where(sql`${results.phash} is not null and bit_count(('x' || ${results.phash})::bit(64) # ('x' || ${hash})::bit(64)) <= 10`)
    .limit(50);
  return { ids: near.map((x) => x.id), method: near.length ? "phash" : null, hash };
}

/** POST /api/takedown (public, no account). Returns the request number. */
export async function submitTakedown(raw: unknown, evidence?: Buffer) {
  const input = TakedownSchema.parse(raw);
  const db = getDb();
  const id = crypto.randomUUID();
  let evidenceKey: string | null = null;
  let match = { ids: [] as string[], method: null as string | null, hash: null as string | null };
  if (evidence?.length) {
    const img = await normalizePhoto(evidence, 2048).catch(() => {
      throw new UserError("bad_evidence", "We couldn't read that image. Send a JPEG or PNG, or paste a link instead.");
    });
    evidenceKey = keys.takedownEvidence(id);
    await getStorage().put(evidenceKey, img.buffer, "image/jpeg");
    // Match on the original bytes (they may still carry our C2PA label), falling back to the normalized copy.
    const m = await matchEvidence(evidence);
    match = m.ids.length ? m : await matchEvidence(img.buffer);
  }
  const dueAt = new Date(Date.now() + env().TAKEDOWN_SLA_HOURS * 3600_000);
  let number = newNumber();
  for (let i = 0; i < 5; i++) {
    const exists = await db.select({ id: takedownRequests.id }).from(takedownRequests).where(eq(takedownRequests.number, number));
    if (!exists.length) break;
    number = newNumber();
  }
  await db.insert(takedownRequests).values({
    id,
    number,
    requesterName: input.requesterName,
    requesterContact: input.requesterContact,
    relationship: input.relationship,
    imageRef: input.imageRef ?? null,
    evidenceKey,
    evidencePhash: match.hash,
    description: input.description,
    matchedResultIds: match.ids,
    matchMethod: match.method,
    dueAt,
  });
  const email = getEmail();
  await email
    .send({ to: input.requesterContact, ...templates.takedownReceived(number, dueAt) })
    .catch((e) => console.error("[takedown] email failed", e));
  const staff = env().TAKEDOWN_NOTIFY_EMAILS.length ? env().TAKEDOWN_NOTIFY_EMAILS : env().ADMIN_EMAILS;
  for (const to of staff) await email.send({ to, ...templates.takedownStaffAlert(number, dueAt) }).catch(() => {});
  return { id, number, dueAt, matched: match.ids.length };
}

/** Public status lookup: number plus the email used, so numbers can't be enumerated. */
export async function takedownStatus(number: string, contact: string) {
  const [t] = await getDb()
    .select({
      number: takedownRequests.number,
      status: takedownRequests.status,
      openedAt: takedownRequests.openedAt,
      dueAt: takedownRequests.dueAt,
      resolvedAt: takedownRequests.resolvedAt,
      contact: takedownRequests.requesterContact,
    })
    .from(takedownRequests)
    .where(eq(takedownRequests.number, number.trim().toUpperCase()));
  if (!t || t.contact.toLowerCase() !== contact.trim().toLowerCase()) throw new NotFoundError("No request with that number and email.");
  const { contact: _c, ...rest } = t;
  return rest;
}

/** Results derived from these (refinements of them, recursively): known copies. */
async function withDerived(ids: string[]): Promise<string[]> {
  const db = getDb();
  const all = new Set(ids);
  let frontier = ids;
  for (let depth = 0; depth < 10 && frontier.length; depth++) {
    const children = await db
      .select({ id: results.id })
      .from(results)
      .innerJoin(requests, eq(results.requestId, requests.id))
      .where(inArray(requests.baseResultId, frontier));
    frontier = children.map((c) => c.id).filter((id) => !all.has(id));
    for (const id of frontier) all.add(id);
  }
  return [...all];
}

export async function removeResults(resultIds: string[], reason: string, takedownId?: string) {
  const db = getDb();
  const storage = getStorage();
  const ids = await withDerived(resultIds);
  const rows = await db.select().from(results).where(inArray(results.id, ids));
  for (const r of rows) {
    for (const k of [r.imageKey, r.previewKey, r.markedKey]) if (k) await storage.delete(k);
    if (r.phash) await db.insert(imageHashes).values({ hash: r.phash, reason, takedownId });
  }
  if (rows.length) {
    await db
      .update(results)
      .set({ deletedAt: new Date(), removedByTakedownId: takedownId ?? null })
      .where(
        inArray(
          results.id,
          rows.map((r) => r.id),
        ),
      );
  }
  return rows;
}

export const ResolveSchema = z.object({
  action: z.enum(["remove", "reject", "need_info", "in_review"]),
  resultIds: z.array(z.string().uuid()).default([]),
  note: z.string().max(2000).optional().nullable(),
});

/** Admin action on a takedown. "remove" deletes matched results and copies, blocks their hashes, and tells both sides. */
export async function resolveTakedown(takedownId: string, adminId: string, raw: unknown, ip?: string | null) {
  const input = ResolveSchema.parse(raw);
  const db = getDb();
  const [t] = await db.select().from(takedownRequests).where(eq(takedownRequests.id, takedownId));
  if (!t) throw new NotFoundError("Takedown not found");
  if (input.action === "in_review") {
    await db.update(takedownRequests).set({ status: "in_review" }).where(eq(takedownRequests.id, t.id));
    await audit(adminId, "takedown_in_review", { type: "takedown", id: t.id }, undefined, ip);
    return;
  }
  let removed: (typeof results.$inferSelect)[] = [];
  if (input.action === "remove") {
    const ids = input.resultIds.length ? input.resultIds : t.matchedResultIds;
    if (!ids.length && !t.evidencePhash) throw new UserError("nothing_to_remove", "Pick the matching results first.");
    removed = await removeResults(ids, `takedown ${t.number}`, t.id);
    if (t.evidencePhash)
      await db.insert(imageHashes).values({ hash: t.evidencePhash, reason: `takedown ${t.number} evidence`, takedownId: t.id });
    const owners = [...new Set(removed.map((r) => r.userId))];
    for (const owner of owners) {
      await db.insert(flags).values({
        objectType: "result",
        objectId: removed.find((r) => r.userId === owner)!.id,
        userId: owner,
        reason: "takedown_removed",
        source: "takedown",
        details: { takedown: t.number },
      });
      const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, owner));
      if (u) {
        await getEmail()
          .send({
            to: u.email,
            subject: "A photo was removed from your library",
            text: `We removed a photo from your library after a removal request (${t.number}) under our terms. Reply to this email if you think this was a mistake.`,
          })
          .catch(() => {});
      }
    }
  }
  const status: TakedownStatus = input.action === "remove" ? "removed" : input.action === "reject" ? "rejected" : "need_info";
  await db
    .update(takedownRequests)
    .set({
      status,
      resolvedAt: status === "need_info" ? null : new Date(),
      resolvedBy: adminId,
      resolutionNote: input.note ?? null,
      matchedResultIds: input.resultIds.length ? input.resultIds : t.matchedResultIds,
      outcomeSentAt: new Date(),
    })
    .where(eq(takedownRequests.id, t.id));
  await getEmail()
    .send({
      to: t.requesterContact,
      ...templates.takedownOutcome(
        t.number,
        status === "removed" ? "removed" : status === "rejected" ? "rejected" : "need_info",
        input.note,
      ),
    })
    .catch((e) => console.error("[takedown] outcome email failed", e));
  await audit(adminId, `takedown_${status}`, { type: "takedown", id: t.id }, { removed: removed.map((r) => r.id) }, ip);
}

export async function openTakedowns() {
  return getDb()
    .select()
    .from(takedownRequests)
    .where(inArray(takedownRequests.status, ["open", "in_review", "need_info"]))
    .orderBy(asc(takedownRequests.dueAt));
}

/** Hourly: remind staff about requests due within 12 hours or overdue. */
export async function takedownsNeedingAttention() {
  return getDb()
    .select({ number: takedownRequests.number, dueAt: takedownRequests.dueAt })
    .from(takedownRequests)
    .where(
      and(
        inArray(takedownRequests.status, ["open", "in_review"]),
        isNull(takedownRequests.resolvedAt),
        sql`${takedownRequests.dueAt} < now() + interval '12 hours'`,
      ),
    );
}
