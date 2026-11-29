import "server-only";
import { setBackgroundRunner } from "@app/core/jobs";
import { after } from "next/server";

/**
 * With JOB_RUNNER=inline (the default on Vercel), background jobs run after
 * the response is sent. after() keeps the function alive until they settle,
 * up to the route's maxDuration. So every route that starts a job exports
 * `maxDuration = 300` (it must be a literal; Next.js reads it at build time).
 * The pipeline usually takes 30-150 s, and a run cut off at the limit is
 * resumed by /api/cron/recover.
 */
setBackgroundRunner((task) => after(task));
