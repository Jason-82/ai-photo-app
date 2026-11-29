import { removeContentRule } from "@app/core/admin";
import { apiAdmin, json, route } from "@/lib/api";

export const DELETE = route<{ id: string }>(async (req, { id }) => {
  const admin = await apiAdmin(req);
  await removeContentRule(admin.id, id);
  return json({ ok: true });
});
