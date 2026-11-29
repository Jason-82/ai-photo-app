import { rateLimit } from "@app/core/rate-limit";
import { takedownStatus } from "@app/core/takedown";
import { z } from "zod";
import { ApiError, clientIp, json, route } from "@/lib/api";

export const POST = route(async (req) => {
  if (!(await rateLimit(`takedown-status:${clientIp(req)}`, 30, 3600))) throw new ApiError(429, "rate_limited", "Too many lookups.");
  const { number, contact } = z.object({ number: z.string().min(5).max(40), contact: z.string().email() }).parse(await req.json());
  return json(await takedownStatus(number, contact));
});
