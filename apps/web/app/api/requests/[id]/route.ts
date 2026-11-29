import { getRequestView } from "@app/core/pipeline/requests";
import { apiUser, json, route } from "@/lib/api";

/** GET /api/requests/{id}: status and results. */
export const GET = route<{ id: string }>(async (req, { id }) => {
  const user = await apiUser(req);
  return json(await getRequestView(user.id, id));
});
