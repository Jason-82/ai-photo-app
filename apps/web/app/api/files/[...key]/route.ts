import { env } from "@app/core/env";
import { getStorage } from "@app/core/storage";
import { LocalStorage, verifyLocalUrl } from "@app/core/storage/local";
import type { NextRequest } from "next/server";

/**
 * Serves local-storage objects through HMAC-signed, expiring links (the dev
 * equivalent of S3 presigned URLs). Never used with STORAGE_DRIVER=s3.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ key: string[] }> }) {
  const storage = getStorage();
  if (env().STORAGE_DRIVER !== "local" || !(storage instanceof LocalStorage)) return new Response("Not found", { status: 404 });
  const key = (await ctx.params).key.map(decodeURIComponent).join("/");
  const sp = req.nextUrl.searchParams;
  const exp = Number(sp.get("exp"));
  const dl = sp.get("dl") ?? "";
  if (!verifyLocalUrl(key, exp, dl, sp.get("sig") ?? "")) return new Response("Link expired", { status: 403 });
  try {
    const { data, contentType } = await storage.read(key);
    return new Response(new Uint8Array(data), {
      headers: {
        "content-type": contentType,
        "cache-control": "private, max-age=300",
        ...(dl ? { "content-disposition": `attachment; filename="${dl.replace(/"/g, "")}"` } : {}),
      },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
