import { getDb } from "@app/core/db/client";
import { results } from "@app/core/db/schema";
import { NotFoundError } from "@app/core/errors";
import { deleteResult } from "@app/core/pipeline/deliver";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { apiUser, json, route } from "@/lib/api";

/** DELETE /api/results/{id} */
export const DELETE = route<{ id: string }>(async (req, { id }) => {
  const user = await apiUser(req, { allowOnboarding: true });
  await deleteResult(user.id, id);
  return json({ ok: true });
});

/** PATCH /api/results/{id}: { favorited } */
export const PATCH = route<{ id: string }>(async (req, { id }) => {
  const user = await apiUser(req, { allowOnboarding: true });
  const { favorited } = z.object({ favorited: z.boolean() }).parse(await req.json());
  const rows = await getDb()
    .update(results)
    .set({ favorited })
    .where(and(eq(results.id, id), eq(results.userId, user.id), isNull(results.deletedAt)))
    .returning({ id: results.id });
  if (!rows.length) throw new NotFoundError("Photo not found");
  return json({ ok: true, favorited });
});
