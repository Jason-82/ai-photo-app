import { declineConsent, recordConsents } from "@app/core/users";
import { z } from "zod";
import { ApiError, apiUser, clientIp, json, route } from "@/lib/api";

const Body = z.union([z.object({ decline: z.literal(true) }), z.object({ biometric: z.literal(true), terms: z.literal(true) })]);

/** The BIPA written release: recorded with text version, hash, time, IP and user agent before any face scan. */
export const POST = route(async (req) => {
  const user = await apiUser(req, { allowOnboarding: true });
  const body = Body.parse(await req.json());
  if ("decline" in body) {
    await declineConsent(user.id);
    const res = json({ ok: true, deleted: true });
    res.cookies.delete("better-auth.session_token");
    res.cookies.delete("__Secure-better-auth.session_token");
    return res;
  }
  if (!user.ageConfirmedAt) throw new ApiError(409, "age_required", "Confirm your age first.");
  await recordConsents(user.id, { ip: clientIp(req), userAgent: req.headers.get("user-agent") });
  return json({ ok: true });
});
