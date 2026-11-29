import { deleteAccountData } from "@app/core/account";
import { closeDb } from "@app/core/db/client";
import { getEmail, templates } from "@app/core/email";
import { env } from "@app/core/env";
import { runRequest } from "@app/core/pipeline/run";
import { runCutout } from "@app/core/pipeline/uploads";
import { getBoss, QUEUES, stopBoss } from "@app/core/queue";
import { pruneRateLimits } from "@app/core/rate-limit";
import { sweepAll } from "@app/core/retention/sweep";
import { takedownsNeedingAttention } from "@app/core/takedown";

/**
 * The job worker: runs the generation pipeline (six candidates in parallel
 * inside each request job), cutouts, account deletion, and the scheduled
 * retention and takedown checks. Run one or more of these next to the web app.
 */
const e = env();
const boss = await getBoss("worker");
const poll = { pollingIntervalSeconds: Math.max(0.5, e.QUEUE_POLL_SECONDS) };

await boss.work<{ requestId: string }>(QUEUES.requestRun, { ...poll, localConcurrency: e.WORKER_CONCURRENCY }, async ([job]) => {
  if (job) await runRequest(job.data.requestId);
});

await boss.work<{ uploadId: string }>(QUEUES.uploadCutout, { ...poll, localConcurrency: 2 }, async ([job]) => {
  if (job) await runCutout(job.data.uploadId);
});

await boss.work<{ userId: string }>(QUEUES.accountDelete, { ...poll, localConcurrency: 1 }, async ([job]) => {
  if (!job) return;
  const { objects } = await deleteAccountData(job.data.userId);
  console.log(`[worker] deleted account ${job.data.userId} (${objects} objects)`);
});

await boss.work(QUEUES.retentionSweep, { pollingIntervalSeconds: 30 }, async () => {
  const out = await sweepAll();
  await pruneRateLimits();
  if (out.candidates || out.uploads || out.inactive || out.takedowns) console.log("[worker] retention sweep", out);
});

await boss.work(QUEUES.takedownWatch, { pollingIntervalSeconds: 30 }, async () => {
  const due = await takedownsNeedingAttention();
  if (!due.length) return;
  const staff = e.TAKEDOWN_NOTIFY_EMAILS.length ? e.TAKEDOWN_NOTIFY_EMAILS : e.ADMIN_EMAILS;
  for (const t of due) for (const to of staff) await getEmail().send({ to, ...templates.takedownStaffAlert(t.number, t.dueAt) });
});

// Every 15 minutes keeps the 24-hour deletions well inside 24 hours.
await boss.schedule(QUEUES.retentionSweep, "*/15 * * * *");
await boss.schedule(QUEUES.takedownWatch, "7 * * * *");

console.log(
  `[worker] ready (concurrency ${e.WORKER_CONCURRENCY}, model ${e.PRIMARY_MODEL}, drivers face=${e.FACE_DRIVER} llm=${e.LLM_DRIVER} cutout=${e.CUTOUT_DRIVER})`,
);

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`[worker] ${signal}: finishing active jobs...`);
  await stopBoss();
  await closeDb();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
