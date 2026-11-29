import { confirmAge } from "@app/core/users";
import { z } from "zod";
import { apiUser, json, route } from "@/lib/api";

export const POST = route(async (req) => {
  const user = await apiUser(req, { allowOnboarding: true });
  z.object({ confirm: z.literal(true) }).parse(await req.json());
  await confirmAge(user.id);
  return json({ ok: true });
});
