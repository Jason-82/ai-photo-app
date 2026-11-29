import { runScheduledSweep } from "@app/core/scheduled";
import { json, route } from "@/lib/api";
import { assertCron } from "@/lib/cron";

export const maxDuration = 300;

/** Every 15 minutes (vercel.json): the retention sweeps, which keep the 24-hour deletion promise. */
export const GET = route(async (req) => {
  assertCron(req);
  return json(await runScheduledSweep());
});
