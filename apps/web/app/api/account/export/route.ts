import { exportAccountData } from "@app/core/account";
import { apiUser, route } from "@/lib/api";

/** GET /api/account/export: a JSON copy of everything held about the user. */
export const GET = route(async (req) => {
  const user = await apiUser(req, { allowOnboarding: true });
  const data = await exportAccountData(user.id);
  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      "content-type": "application/json",
      "content-disposition": `attachment; filename="my-data-${new Date().toISOString().slice(0, 10)}.json"`,
      "cache-control": "no-store",
    },
  });
});
