import { getEmail, templates } from "./email";
import { env } from "./env";
import { pruneRateLimits } from "./rate-limit";
import { sweepAll } from "./retention/sweep";
import { takedownsNeedingAttention } from "./takedown";

/**
 * The scheduled tasks, shared by the worker's pg-boss schedules and the
 * Vercel Cron routes under /api/cron (see apps/web/vercel.json).
 */

/** Every 15 minutes: the retention sweeps (24-hour deletions, inactive face data, old takedowns). */
export async function runScheduledSweep() {
  const out = await sweepAll();
  await pruneRateLimits();
  return out;
}

/** Hourly: email staff about takedown requests nearing their 48-hour deadline. */
export async function runTakedownAlerts(): Promise<number> {
  const due = await takedownsNeedingAttention();
  if (!due.length) return 0;
  const e = env();
  const staff = e.TAKEDOWN_NOTIFY_EMAILS.length ? e.TAKEDOWN_NOTIFY_EMAILS : e.ADMIN_EMAILS;
  if (!staff.length) console.error("[takedown] requests are nearing their deadline but TAKEDOWN_NOTIFY_EMAILS and ADMIN_EMAILS are empty");
  for (const t of due) for (const to of staff) await getEmail().send({ to, ...templates.takedownStaffAlert(t.number, t.dueAt) });
  return due.length;
}
