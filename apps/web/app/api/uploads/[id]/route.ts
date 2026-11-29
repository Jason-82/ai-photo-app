import { deleteUpload } from "@app/core/pipeline/uploads";
import { apiUser, json, route } from "@/lib/api";

export const DELETE = route<{ id: string }>(async (req, { id }) => {
  const user = await apiUser(req);
  await deleteUpload(user.id, id);
  return json({ ok: true });
});
