import { getDb } from "@app/core/db/client";
import { flags, resultFeedback, results } from "@app/core/db/schema";
import { NotFoundError } from "@app/core/errors";
import { recordEvent } from "@app/core/events";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { apiUser, json, route } from "@/lib/api";

const Body = z.object({
  kind: z.enum(["not_me", "artifact", "wrong_scene", "inappropriate", "other"]),
  note: z.string().max(500).optional(),
});

/** POST /api/results/{id}/feedback: in-app reports, including Gate B's "doesn't look like me". */
export const POST = route<{ id: string }>(async (req, { id }) => {
  const user = await apiUser(req, { allowOnboarding: true });
  const body = Body.parse(await req.json());
  const db = getDb();
  const [r] = await db
    .select()
    .from(results)
    .where(and(eq(results.id, id), eq(results.userId, user.id)));
  if (!r) throw new NotFoundError("Photo not found");
  await db.insert(resultFeedback).values({ resultId: id, userId: user.id, kind: body.kind, note: body.note }).onConflictDoNothing();
  if (body.kind === "inappropriate") {
    await db.insert(flags).values({
      objectType: "result",
      objectId: id,
      userId: user.id,
      reason: "user_reported",
      source: "user",
      details: { note: body.note },
    });
  }
  await recordEvent(user.id, "result_feedback", { resultId: id, kind: body.kind });
  return json({ ok: true });
});
