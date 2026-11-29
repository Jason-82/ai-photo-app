import { upsertPreset } from "@app/core/admin";
import { apiAdmin, json, route } from "@/lib/api";

export const POST = route(async (req) => {
  const admin = await apiAdmin(req);
  await upsertPreset(admin.id, await req.json());
  return json({ ok: true });
});
