import { requestAccountDeletion } from "@app/core/account";
import { z } from "zod";
import { apiUser, json, route } from "@/lib/api";

/** DELETE /api/account: delete the account and all data (selfie, uploads, results). */
export const DELETE = route(async (req) => {
  const user = await apiUser(req, { allowOnboarding: true });
  z.object({ confirm: z.literal("DELETE") }).parse(await req.json());
  await requestAccountDeletion(user.id);
  return json({ ok: true });
});
