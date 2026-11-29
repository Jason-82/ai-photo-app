import { userAction } from "@app/core/admin";
import { apiAdmin, clientIp, json, route } from "@/lib/api";

export const POST = route<{ id: string }>(async (req, { id }) => {
  const admin = await apiAdmin(req);
  await userAction(admin.id, id, await req.json(), clientIp(req));
  return json({ ok: true });
});
