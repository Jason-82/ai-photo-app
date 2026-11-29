import { createRefinement } from "@app/core/pipeline/requests";
import { apiUser, json, route } from "@/lib/api";

/** POST /api/requests/{id}/refine: { resultId, text } */
export const POST = route<{ id: string }>(async (req, { id }) => {
  const user = await apiUser(req);
  const request = await createRefinement(user.id, id, await req.json());
  return json({ id: request.id, status: request.status }, 201);
});
