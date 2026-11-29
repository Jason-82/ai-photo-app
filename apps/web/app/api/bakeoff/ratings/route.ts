import { saveRating } from "@app/core/bakeoff";
import { z } from "zod";
import { json, route } from "@/lib/api";

const Body = z.object({
  token: z.string().min(10),
  imageId: z.string().uuid(),
  samePerson: z.number().int().min(1).max(5),
  realPhoto: z.boolean(),
  artifacts: z.array(z.string().max(40)).max(10),
  promptMatch: z.number().int().min(1).max(5),
});

export const POST = route(async (req) => {
  const b = Body.parse(await req.json());
  await saveRating(b.token, b.imageId, b);
  return json({ ok: true });
});
