import { startLiveness } from "@app/core/pipeline/verification";
import { rateLimit } from "@app/core/rate-limit";
import { ApiError, apiUser, json, route } from "@/lib/api";

/** POST /api/verify/liveness: start a liveness session bound to this user. */
export const POST = route(async (req) => {
  const user = await apiUser(req, { allowOnboarding: true });
  if (!(await rateLimit(`liveness:${user.id}`, 10, 3600)))
    throw new ApiError(429, "rate_limited", "Too many attempts. Try again in an hour.");
  return json(await startLiveness(user.id));
});
