import { downloadResult } from "@app/core/pipeline/deliver";
import { NextResponse } from "next/server";
import { apiUser, json, route } from "@/lib/api";

/**
 * GET /api/results/{id}/download?mark=1|0: the labeled full-resolution file
 * through an expiring link. JSON with ?format=json, otherwise a redirect.
 */
export const GET = route<{ id: string }>(async (req, { id }) => {
  const user = await apiUser(req, { allowOnboarding: true });
  const markParam = req.nextUrl.searchParams.get("mark");
  const mark = markParam === null ? user.visibleMarkDefault : markParam === "1";
  const { url } = await downloadResult(user.id, id, { mark });
  if (req.nextUrl.searchParams.get("format") === "json") return json({ url });
  return NextResponse.redirect(url, 302);
});
