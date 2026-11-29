import { recoverJobs } from "@app/core/jobs";
import { json, route } from "@/lib/api";
import { assertCron } from "@/lib/cron";

/** Seconds. Recovered jobs run after the response, inside this function. */
export const maxDuration = 300;

/** Every minute (vercel.json): restart jobs whose function died part way, and any nobody started. */
export const GET = route(async (req) => {
  assertCron(req);
  const jobs = await recoverJobs(4);
  return json({ recovered: jobs.map((j) => j.name) });
});
