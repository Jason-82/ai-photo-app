import { viewImageThumb, viewImageUrl } from "@app/core/admin";
import { NextResponse } from "next/server";
import { z } from "zod";
import { apiAdmin, clientIp, route } from "@/lib/api";

/** Every staff view of a user image goes through here and is written to the audit log. */
export const GET = route<{ kind: string; id: string }>(async (req, { kind, id }) => {
  const admin = await apiAdmin(req);
  const k = z.enum(["candidate", "upload", "result", "verification"]).parse(kind);
  const imageId = z.string().uuid().parse(id);
  if (req.nextUrl.searchParams.get("thumb") === "1") {
    const jpeg = await viewImageThumb(admin.id, k, imageId, clientIp(req));
    return new NextResponse(new Uint8Array(jpeg), { headers: { "content-type": "image/jpeg", "cache-control": "private, no-store" } });
  }
  const url = await viewImageUrl(admin.id, k, imageId, clientIp(req));
  return NextResponse.redirect(url, { status: 302, headers: { "cache-control": "no-store" } });
});
