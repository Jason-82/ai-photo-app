import { runTakedownAlerts } from "@app/core/scheduled";
import { json, route } from "@/lib/api";
import { assertCron } from "@/lib/cron";

export const maxDuration = 60;

/** Hourly (vercel.json): email staff about takedown requests nearing their 48-hour deadline. */
export const GET = route(async (req) => {
  assertCron(req);
  return json({ alerts: await runTakedownAlerts() });
});
