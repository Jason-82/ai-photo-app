import { setVisibleMarkDefault } from "@app/core/account";
import { z } from "zod";
import { apiUser, json, route } from "@/lib/api";

export const POST = route(async (req) => {
  const user = await apiUser(req, { allowOnboarding: true });
  const { visibleMarkDefault } = z.object({ visibleMarkDefault: z.boolean() }).parse(await req.json());
  await setVisibleMarkDefault(user.id, visibleMarkDefault);
  return json({ ok: true });
});
