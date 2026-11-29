import { getDb } from "@app/core/db/client";
import { results } from "@app/core/db/schema";
import { getStorage } from "@app/core/storage";
import { and, desc, eq, isNull } from "drizzle-orm";
import { apiUser, json, route } from "@/lib/api";

export const GET = route(async (req) => {
  const user = await apiUser(req, { allowOnboarding: true });
  const favorites = req.nextUrl.searchParams.get("favorites") === "1";
  const rows = await getDb()
    .select()
    .from(results)
    .where(and(eq(results.userId, user.id), isNull(results.deletedAt), favorites ? eq(results.favorited, true) : undefined))
    .orderBy(desc(results.createdAt))
    .limit(200);
  const storage = getStorage();
  return json({
    results: await Promise.all(
      rows.map(async (r) => ({
        id: r.id,
        requestId: r.requestId,
        favorited: r.favorited,
        createdAt: r.createdAt,
        previewUrl: await storage.signedUrl(r.previewKey),
      })),
    ),
  });
});
