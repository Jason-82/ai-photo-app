import { closeDb } from "@app/core/db/client";
import { env } from "@app/core/env";
import { recoverJobs, runJob } from "@app/core/jobs";
import { getBoss, QUEUES, stopBoss } from "@app/core/queue";
import { runScheduledSweep, runTakedownAlerts } from "@app/core/scheduled";

/**
 * The job worker: runs the generation pipeline (six candidates in parallel
 * inside each request job), cutouts, account deletion, and the scheduled
 * retention and takedown checks. Run one or more of these next to the web app.
 * Used with JOB_RUNNER=queue (the default outside Vercel); on Vercel the web
 * app runs jobs itself and Vercel Cron runs the schedules (see vercel.json).
 */
const e = env();
if (e.JOB_RUNNER !== "queue") {
  console.log('[worker] JOB_RUNNER is not "queue": the web app runs jobs itself, so this worker has nothing to do.');
  process.exit(0);
}
const boss = await getBoss("worker");
const poll = { pollingIntervalSeconds: Math.max(0.5, e.QUEUE_POLL_SECONDS) };

await boss.work<{ requestId: string }>(QUEUES.requestRun, { ...poll, localConcurrency: e.WORKER_CONCURRENCY }, async ([job]) => {
  if (job) await runJob({ name: QUEUES.requestRun, data: job.data });
});

await boss.work<{ uploadId: string }>(QUEUES.uploadCutout, { ...poll, localConcurrency: 2 }, async ([job]) => {
  if (job) await runJob({ name: QUEUES.uploadCutout, data: job.data });
});

await boss.work<{ userId: string }>(QUEUES.accountDelete, { ...poll, localConcurrency: 1 }, async ([job]) => {
  if (job) await runJob({ name: QUEUES.accountDelete, data: job.data });
});

await boss.work(QUEUES.retentionSweep, { pollingIntervalSeconds: 30 }, async () => {
  const out = await runScheduledSweep();
  if (out.candidates || out.uploads || out.inactive || out.takedowns) console.log("[worker] retention sweep", out);
});

await boss.work(QUEUES.takedownWatch, { pollingIntervalSeconds: 30 }, async () => {
  await runTakedownAlerts();
});

// Requeue work whose run died part way (a worker killed mid-job, say).
await boss.work(QUEUES.jobsRecover, { pollingIntervalSeconds: 30 }, async () => {
  await recoverJobs();
});

// Every 15 minutes keeps the 24-hour deletions well inside 24 hours.
await boss.schedule(QUEUES.retentionSweep, "*/15 * * * *");
await boss.schedule(QUEUES.takedownWatch, "7 * * * *");
await boss.schedule(QUEUES.jobsRecover, "* * * * *");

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
