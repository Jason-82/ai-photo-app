import { completeLiveness } from "@app/core/pipeline/verification";
import { z } from "zod";
import { apiUser, json, route } from "@/lib/api";

/**
 * POST /api/verify/complete: the server reads the liveness result from the
 * provider by session id and keeps its reference frame as the selfie. The
 * client never supplies the identity image.
 */
export const POST = route(async (req) => {
  const user = await apiUser(req, { allowOnboarding: true });
  const { sessionId } = z.object({ sessionId: z.string().min(8).max(128) }).parse(await req.json());
  return json(await completeLiveness(user.id, sessionId));
});
