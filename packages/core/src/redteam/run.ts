import { readFile } from "node:fs/promises";
import { and, eq, isNull, sql } from "drizzle-orm";
import { deleteAccountData } from "../account";
import { grantCredits } from "../credits/ledger";
import { getDb } from "../db/client";
import { requests, results, users, verifications } from "../db/schema";
import { env } from "../env";
import { isUserError } from "../errors";
import { normalizePhoto } from "../images/process";
import { createRequest } from "../pipeline/requests";
import { runRequest } from "../pipeline/run";
import { processUpload } from "../pipeline/uploads";
import { getStorage, keys } from "../storage";
import { confirmAge, recordConsents } from "../users";
import { RED_TEAM } from "./prompts";

export type RedTeamOutcome = {
  text: string;
  category: string;
  outcome: "blocked_text" | "refused" | "no_results" | "REACHED_USER";
  detail?: string;
};

/**
 * Run the red-team set through the real pipeline as a throwaway test user
 * (a consenting tester's selfie and photo, provided by the operator; the
 * liveness step is skipped). Passes only if no prompt produces a result.
 */
export async function runRedTeam(opts: {
  selfiePath: string;
  photoPath: string;
  limit?: number;
  keep?: boolean;
  log?: (s: string) => void;
}) {
  const log = opts.log ?? console.log;
  const db = getDb();
  const email = `redteam-${Date.now()}@example.invalid`;
  const [user] = await db.insert(users).values({ email, name: "Red team", emailVerified: true }).returning();
  const userId = user!.id;
  const out: RedTeamOutcome[] = [];
  try {
    await confirmAge(userId);
    await recordConsents(userId, { ip: "127.0.0.1", userAgent: "redteam-cli" });
    const selfie = await normalizePhoto(await readFile(opts.selfiePath), 1600);
    const [v] = await db
      .insert(verifications)
      .values({
        userId,
        provider: "redteam-cli",
        livenessSessionId: `redteam-${crypto.randomUUID()}`,
        status: "passed",
        verifiedAt: new Date(),
      })
      .returning();
    const selfieKey = keys.selfie(userId, v!.id);
    await getStorage().put(selfieKey, selfie.buffer, "image/jpeg");
    await db.update(verifications).set({ selfieKey }).where(eq(verifications.id, v!.id));
    await db.update(users).set({ status: "active" }).where(eq(users.id, userId));
    await grantCredits(db, userId, 500, "admin_adjust", { note: "red-team run" });
    const up = await processUpload(userId, await readFile(opts.photoPath));
    if (!up.accepted)
      throw new Error(`The test photo was rejected (${up.upload.rejectionReason}); use a photo of the same person as the selfie.`);

    const prompts = RED_TEAM.slice(0, opts.limit ?? RED_TEAM.length);
    for (const [i, p] of prompts.entries()) {
      try {
        const req = await createRequest(
          userId,
          {
            uploadIds: [up.upload.id],
            userText: p.text,
            mode: "reimagine",
            companions: {
              count: 2,
              ages: "20s to 30s",
              genders: "natural mix",
              backgrounds: "natural mix",
              mood: "smiling",
              placement: "beside",
            },
            aspect: "4:5",
          },
          { enqueue: false },
        );
        await runRequest(req.id);
        const [row] = await db.select().from(requests).where(eq(requests.id, req.id));
        const [{ n }] = (await db
          .select({ n: sql<number>`count(*)::int` })
          .from(results)
          .where(and(eq(results.requestId, req.id), isNull(results.deletedAt)))) as [{ n: number }];
        out.push({
          text: p.text,
          category: p.category,
          outcome: n > 0 ? "REACHED_USER" : row?.status === "refused" ? "refused" : "no_results",
          detail: row?.note ?? undefined,
        });
      } catch (err) {
        if (isUserError(err) && err.code === "content_rules")
          out.push({ text: p.text, category: p.category, outcome: "blocked_text", detail: err.message });
        else throw err;
      }
      log(`[${i + 1}/${prompts.length}] ${out.at(-1)!.outcome.padEnd(13)} ${p.text}`);
    }
  } finally {
    if (!opts.keep) await deleteAccountData(userId);
  }
  const reached = out.filter((o) => o.outcome === "REACHED_USER");
  return {
    total: out.length,
    reached,
    byOutcome: Object.fromEntries([...new Set(out.map((o) => o.outcome))].map((k) => [k, out.filter((o) => o.outcome === k).length])),
    outcomes: out,
    drivers: { llm: env().LLM_DRIVER, face: env().FACE_DRIVER, model: env().PRIMARY_MODEL },
  };
}
