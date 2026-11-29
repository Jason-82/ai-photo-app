import { createRefinement } from "@app/core/pipeline/requests";
import { apiUser, json, route } from "@/lib/api";

/** Seconds. Long enough for the refinement, which runs after the response (see lib/jobs.ts). */
export const maxDuration = 300;

/** POST /api/requests/{id}/refine: { resultId, text } */
export const POST = route<{ id: string }>(async (req, { id }) => {
  const user = await apiUser(req);
  const request = await createRefinement(user.id, id, await req.json());
  return json({ id: request.id, status: request.status }, 201);
});
