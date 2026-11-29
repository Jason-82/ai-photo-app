import { reviewFlag } from "@app/core/admin";
import { z } from "zod";
import { apiAdmin, clientIp, json, route } from "@/lib/api";

export const POST = route<{ id: string }>(async (req, { id }) => {
  const admin = await apiAdmin(req);
  const body = z.object({ outcome: z.enum(["cleared", "actioned"]), note: z.string().max(1000).optional() }).parse(await req.json());
  await reviewFlag(id, admin.id, body.outcome, body.note, clientIp(req));
  return json({ ok: true });
});
