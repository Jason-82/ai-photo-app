import { requestAccountDeletion } from "@app/core/account";
import { z } from "zod";
import { apiUser, json, route } from "@/lib/api";

/** Seconds. Long enough for account deletion, which runs after the response (see lib/jobs.ts). */
export const maxDuration = 300;

/** DELETE /api/account: delete the account and all data (selfie, uploads, results). */
export const DELETE = route(async (req) => {
  const user = await apiUser(req, { allowOnboarding: true });
  z.object({ confirm: z.literal("DELETE") }).parse(await req.json());
  await requestAccountDeletion(user.id);
  return json({ ok: true });
});
