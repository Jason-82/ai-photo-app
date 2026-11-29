import { listUploads, processUpload } from "@app/core/pipeline/uploads";
import { rateLimit } from "@app/core/rate-limit";
import { getStorage } from "@app/core/storage";
import { ApiError, apiUser, json, readImageFile, route } from "@/lib/api";

/** Seconds. Long enough for the cutout, which runs after the response (see lib/jobs.ts). */
export const maxDuration = 300;

/** GET /api/uploads: the user's accepted photos. */
export const GET = route(async (req) => {
  const user = await apiUser(req);
  const rows = await listUploads(user.id);
  const storage = getStorage();
  return json({
    uploads: await Promise.all(
      rows.map(async (u) => ({
        id: u.id,
        createdAt: u.createdAt,
        cutoutStatus: u.cutoutStatus,
        otherFaces: u.otherFaceCount,
        url: await storage.signedUrl(u.referenceKey ?? u.imageKey),
      })),
    ),
  });
});

/** POST /api/uploads: upload a photo; returns the match result at once. */
export const POST = route(async (req) => {
  const user = await apiUser(req);
  if (!(await rateLimit(`upload:${user.id}`, 40, 3600))) throw new ApiError(429, "rate_limited", "Too many uploads. Try again later.");
  const { buffer } = await readImageFile(req);
  const { upload, accepted, message } = await processUpload(user.id, buffer);
  return json(
    {
      accepted,
      message,
      upload: accepted
        ? {
            id: upload.id,
            cutoutStatus: upload.cutoutStatus,
            otherFaces: upload.otherFaceCount,
            url: await getStorage().signedUrl(upload.referenceKey ?? upload.imageKey),
          }
        : null,
    },
    accepted ? 201 : 422,
  );
});
