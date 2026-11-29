import { getLivenessService, MockLivenessService } from "@app/core/checks";
import { normalizePhoto } from "@app/core/images/process";
import { z } from "zod";
import { ApiError, apiUser, json, readImageFile, route } from "@/lib/api";

/** Development only: the camera frame for a mock liveness session. Absent in production. */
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
