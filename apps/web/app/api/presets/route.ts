import { getDb } from "@app/core/db/client";
import { presets } from "@app/core/db/schema";
import { asc, eq } from "drizzle-orm";
import { json, route } from "@/lib/api";

export const GET = route(async () => {
  const rows = await getDb().select().from(presets).where(eq(presets.active, true)).orderBy(asc(presets.sortOrder));
  return json({ presets: rows.map(({ id, name, description, tags, gradient }) => ({ id, name, description, tags, gradient })) });
});
