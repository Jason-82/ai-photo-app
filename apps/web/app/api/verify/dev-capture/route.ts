import { getLivenessService, MockLivenessService } from "@app/core/checks";
import { normalizePhoto } from "@app/core/images/process";
import { z } from "zod";
import { ApiError, apiUser, json, readImageFile, route } from "@/lib/api";

/** The camera frame for a mock liveness session: development, or an all-mock demo. 404 with real liveness. */
export const POST = route(async (req) => {
  await apiUser(req, { allowOnboarding: true });
  const svc = getLivenessService();
  if (!(svc instanceof MockLivenessService)) throw new ApiError(404, "not_found", "Not found");
  const { buffer, form } = await readImageFile(req);
  const sessionId = z.string().parse(form.get("sessionId"));
  const photo = await normalizePhoto(buffer, 1600);
  await svc.attachCapture(sessionId, photo.buffer);
  return json({ ok: true });
});
