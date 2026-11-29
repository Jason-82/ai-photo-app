import { createRequest, listRecentRequests } from "@app/core/pipeline/requests";
import { apiUser, json, route } from "@/lib/api";

/** Seconds. Long enough for the generation pipeline, which runs after the response (see lib/jobs.ts). */
export const maxDuration = 300;

/** POST /api/requests: create a generation request (one credit). */
export const POST = route(async (req) => {
  const user = await apiUser(req);
  const request = await createRequest(user.id, await req.json());
  return json({ id: request.id, status: request.status }, 201);
});

export const GET = route(async (req) => {
  const user = await apiUser(req);
  const rows = await listRecentRequests(user.id);
  return json({
    requests: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      status: r.status,
      createdAt: r.createdAt,
      scenePreset: r.scenePreset,
      userText: r.userText,
    })),
  });
});
