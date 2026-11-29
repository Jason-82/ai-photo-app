import { nextForRater } from "@app/core/bakeoff";
import { json, route } from "@/lib/api";

/** Bake-off rating: the next image for the rater holding this link (no account; the token is the credential). */
export const GET = route(async (req) => {
  const token = req.nextUrl.searchParams.get("token") ?? "";
  return json(await nextForRater(token));
});
