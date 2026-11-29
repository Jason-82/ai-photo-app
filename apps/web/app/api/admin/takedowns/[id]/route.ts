import { resolveTakedown } from "@app/core/takedown";
import { apiAdmin, clientIp, json, route } from "@/lib/api";

export const POST = route<{ id: string }>(async (req, { id }) => {
  const admin = await apiAdmin(req);
  await resolveTakedown(id, admin.id, await req.json(), clientIp(req));
  return json({ ok: true });
});
