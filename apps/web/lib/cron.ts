import "server-only";
import { timingSafeEqual } from "node:crypto";
import { env } from "@app/core/env";
import type { NextRequest } from "next/server";
import { ApiError } from "./api";

/**
 * Vercel Cron calls these routes with "Authorization: Bearer <CRON_SECRET>"
 * when the project has a CRON_SECRET environment variable. Anyone else gets
 * a 401. Without a secret they only answer in development.
 */
export function assertCron(req: NextRequest): void {
  const secret = env().CRON_SECRET;
  if (!secret) {
    if (env().NODE_ENV === "production") throw new ApiError(503, "cron_not_configured", "Set CRON_SECRET to enable scheduled jobs.");
    return;
  }
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new ApiError(401, "unauthorized", "Unauthorized");
}
