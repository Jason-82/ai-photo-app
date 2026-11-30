import "server-only";
import { env } from "@app/core/env";
import { isUserError } from "@app/core/errors";
import { getUser, mayUseApp, PRIVATE_TEST_MESSAGE, type User } from "@app/core/users";
import { type NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import { auth } from "./auth";
// Registers how background jobs run inside a request (Next.js after()).
import "./jobs";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "cache-control": "no-store" } });
}

export function errorResponse(err: unknown) {
  if (err instanceof ApiError) return json({ error: { code: err.code, message: err.message } }, err.status);
  if (isUserError(err)) return json({ error: { code: err.code, message: err.message, details: err.details } }, err.status);
  if (err instanceof ZodError) {
    const first = err.issues[0];
    return json(
      {
        error: {
          code: "invalid_input",
          message: first ? `${first.path.join(".") || "input"}: ${first.message}` : "Invalid input",
          issues: err.issues,
        },
      },
      400,
    );
  }
  console.error("[api] unhandled error", err);
  // Bad AWS keys stop every upload and selfie check; say it's the face check, not the photo (the log has the fix).
  if (err instanceof Error && err.name === "RekognitionAccessError")
    return json(
      { error: { code: "face_check_unavailable", message: "Our face check isn't working right now. Please try again later." } },
      503,
    );
  return json({ error: { code: "server_error", message: "Something went wrong. Please try again." } }, 500);
}

/**
 * CSRF defense for cookie-authenticated state changes: the Origin (or
 * Referer) must be this app. Webhooks and the public takedown form are
 * excluded by their callers.
 */
export function assertSameOrigin(req: NextRequest) {
  if (req.method === "GET" || req.method === "HEAD") return;
  const origin = req.headers.get("origin") ?? req.headers.get("referer");
  const app = new URL(env().APP_URL);
  if (!origin) throw new ApiError(403, "bad_origin", "Missing origin.");
  const o = new URL(origin);
  const host = req.headers.get("host");
  if (o.host !== app.host && o.host !== host) throw new ApiError(403, "bad_origin", "Cross-site request blocked.");
}

export async function apiUser(req: NextRequest, opts: { allowOnboarding?: boolean } = {}): Promise<User> {
  assertSameOrigin(req);
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) throw new ApiError(401, "unauthorized", "Please sign in.");
  const user = await getUser(session.user.id);
  if (!mayUseApp(user.email)) throw new ApiError(403, "private_test", PRIVATE_TEST_MESSAGE);
  if (user.status === "suspended" || user.status === "banned") throw new ApiError(403, "suspended", "Your account is suspended.");
  if (user.status === "deleting") throw new ApiError(403, "deleting", "This account is being deleted.");
  if (!opts.allowOnboarding && user.status !== "active") throw new ApiError(409, "onboarding_incomplete", "Finish signing up first.");
  return user;
}

export async function apiAdmin(req: NextRequest): Promise<User> {
  const user = await apiUser(req, { allowOnboarding: true });
  if (user.role !== "admin") throw new ApiError(403, "forbidden", "Admins only.");
  return user;
}

export function clientIp(req: NextRequest): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "unknown";
}

type Ctx<P> = { params: Promise<P> };

/** Wrap a route handler: consistent JSON errors. */
export function route<P = Record<string, string>>(fn: (req: NextRequest, params: P) => Promise<Response>) {
  return async (req: NextRequest, ctx: Ctx<P>) => {
    try {
      return await fn(req, (await ctx.params) ?? ({} as P));
    } catch (err) {
      return errorResponse(err);
    }
  };
}

export async function readImageFile(req: NextRequest, field = "file"): Promise<{ buffer: Buffer; form: FormData }> {
  const form = await req.formData();
  const file = form.get(field);
  if (!(file instanceof Blob) || file.size === 0) throw new ApiError(400, "no_file", "Choose a photo to upload.");
  if (file.size > env().UPLOAD_MAX_BYTES) throw new ApiError(413, "too_large", "That photo is too large. The limit is 15 MB.");
  return { buffer: Buffer.from(await file.arrayBuffer()), form };
}

export function isDevDrivers(): boolean {
  return env().NODE_ENV !== "production";
}
