import { userAction } from "@app/core/admin";
import { apiAdmin, clientIp, json, route } from "@/lib/api";

/** Seconds. Long enough for an account deletion started here, which runs after the response (see lib/jobs.ts). */
export const maxDuration = 300;

export const POST = route<{ id: string }>(async (req, { id }) => {
  const admin = await apiAdmin(req);
  await userAction(admin.id, id, await req.json(), clientIp(req));
  return json({ ok: true });
});
