import { env } from "@app/core/env";
import { rateLimit } from "@app/core/rate-limit";
import { submitTakedown } from "@app/core/takedown";
import type { NextRequest } from "next/server";
import { ApiError, clientIp, json, route } from "@/lib/api";

async function verifyTurnstile(token: string | null, ip: string): Promise<boolean> {
  const secret = env().TURNSTILE_SECRET_KEY;
  if (!secret) return true;
  if (!token) return false;
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: new URLSearchParams({ secret, response: token, remoteip: ip }),
  });
  return Boolean(((await res.json()) as { success?: boolean }).success);
}

/** POST /api/takedown: public, no account needed. Multipart form; optional "evidence" image. */
export const POST = route(async (req: NextRequest) => {
  const ip = clientIp(req);
  if (!(await rateLimit(`takedown:${ip}`, env().TAKEDOWN_FORM_LIMIT_PER_HOUR, 3600))) {
    throw new ApiError(429, "rate_limited", "Too many requests from this network. Email us instead.");
  }
  const form = await req.formData();
  if (!(await verifyTurnstile(form.get("cf-turnstile-response") as string | null, ip)))
    throw new ApiError(400, "captcha", "Please complete the check.");
  const evidenceFile = form.get("evidence");
  const evidence = evidenceFile instanceof Blob && evidenceFile.size > 0 ? Buffer.from(await evidenceFile.arrayBuffer()) : undefined;
  if (evidence && evidence.length > env().UPLOAD_MAX_BYTES)
    throw new ApiError(413, "too_large", "That image is too large. The limit is 15 MB.");
  const result = await submitTakedown(
    {
      requesterName: form.get("requesterName"),
      requesterContact: form.get("requesterContact"),
      relationship: form.get("relationship"),
      imageRef: form.get("imageRef") || null,
      description: form.get("description"),
      attest: form.get("attest") === "on" || form.get("attest") === "true",
    },
    evidence,
  );
  return json({ number: result.number, dueAt: result.dueAt }, 201);
});
