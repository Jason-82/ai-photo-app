import { setPassMark, setVisibleMarkDefault } from "@app/core/account";
import { PASS_MARK_MAX, PASS_MARK_MIN } from "@app/core/pipeline/settings";
import { z } from "zod";
import { apiUser, json, route } from "@/lib/api";

const Settings = z.object({
  visibleMarkDefault: z.boolean().optional(),
  /** The face match pass mark; null goes back to the default. */
  likenessThreshold: z.number().min(PASS_MARK_MIN).max(PASS_MARK_MAX).nullable().optional(),
});

export const POST = route(async (req) => {
  const user = await apiUser(req, { allowOnboarding: true });
  const body = Settings.parse(await req.json());
  const out: { ok: true; likenessThreshold?: number | null } = { ok: true };
  if (body.visibleMarkDefault !== undefined) await setVisibleMarkDefault(user.id, body.visibleMarkDefault);
  if (body.likenessThreshold !== undefined) out.likenessThreshold = await setPassMark(user.id, body.likenessThreshold);
  return json(out);
});
