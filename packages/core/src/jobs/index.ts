import { and, asc, eq, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import { getDb } from "../db/client";
import { type RequestStatus, requests, uploads, users } from "../db/schema";
import { env } from "../env";
import { enqueue, QUEUES } from "../queue";

/**
 * Background jobs, run one of two ways (JOB_RUNNER):
 *
 * - "queue": sent to pg-boss and run by apps/worker, a long-running process.
 * - "inline" (the default on Vercel): run inside the web app's function
 *   after the response is sent, through Next.js after(). A function can die
 *   mid-job (a timeout or a crash), so every job's state lives in its own
 *   row, runs are guarded by a lease, and a cron route calls recoverJobs()
 *   every minute to restart anything stuck.
 *
 * Every job is safe to run twice: a second run resumes or does nothing.
 */
export type Job =
  | { name: typeof QUEUES.requestRun; data: { requestId: string } }
  | { name: typeof QUEUES.uploadCutout; data: { uploadId: string } }
  | { name: typeof QUEUES.accountDelete; data: { userId: string } };

type BackgroundRunner = (task: () => Promise<void>) => void;
type Holder = { runner?: BackgroundRunner };
const g = globalThis as unknown as { __appJobs?: Holder };
g.__appJobs ??= {};
const holder = g.__appJobs;

/**
 * How inline jobs outlive the request that starts them. The web app passes
 * Next.js after(), which on Vercel keeps the function alive (up to the
 * route's maxDuration) until the job settles. Without one (tests, CLIs) a
 * job just runs as a detached promise in this long-lived process.
 */
export function setBackgroundRunner(runner: BackgroundRunner | undefined): void {
  holder.runner = runner;
}

function singletonKey(job: Job): string {
  return Object.values(job.data)[0] as string;
}

/** Start a job: queue it for the worker, or run it in the background of the current request. */
export async function dispatch(job: Job): Promise<void> {
  if (env().JOB_RUNNER === "queue") {
    await enqueue(job.name, job.data, { singletonKey: singletonKey(job) });
    return;
  }
  const task = async () => {
    try {
      await runJob(job);
    } catch (err) {
      // Recovery picks the job up again; see recoverJobs().
      console.error(`[jobs] ${job.name} ${singletonKey(job)} failed`, err);
    }
  };
  if (holder.runner) {
    try {
      holder.runner(task);
      return;
    } catch (err) {
      // e.g. after() called outside a request: run it detached instead (recovery covers a lost run).
      console.warn(`[jobs] background runner unavailable (${(err as Error).message}); running ${job.name} detached`);
    }
  }
  void task();
}

/** Run one job in this process. Handlers load lazily, which keeps this module free of import cycles. */
export async function runJob(job: Job): Promise<void> {
  switch (job.name) {
    case QUEUES.requestRun: {
      const { runRequest } = await import("../pipeline/run");
      await runRequest(job.data.requestId);
      return;
    }
    case QUEUES.uploadCutout: {
      const { runCutout } = await import("../pipeline/uploads");
      await runCutout(job.data.uploadId);
      return;
    }
    case QUEUES.accountDelete: {
      const { deleteAccountData } = await import("../account");
      const { objects } = await deleteAccountData(job.data.userId);
      console.log(`[jobs] deleted account ${job.data.userId} (${objects} objects)`);
      return;
    }
  }
}

const TERMINAL: RequestStatus[] = ["complete", "partial", "failed", "refused"];

/**
 * Jobs that should be running but aren't: requests whose lease lapsed (the
 * run died) or that no run ever claimed, cutouts still pending, and account
 * deletions that never finished. Oldest first.
 */
export async function findStuckJobs(limit = 4): Promise<Job[]> {
  const db = getDb();
  // The worker may simply be busy, so only step in for its unclaimed requests much later.
  const unclaimedAfter = env().JOB_RUNNER === "inline" ? 45 : 600;
  const stuckRequests = await db
    .select({ id: requests.id })
    .from(requests)
    .where(
      and(
        notInArray(requests.status, TERMINAL),
        or(
          lt(requests.leaseUntil, sql`now()`),
          and(isNull(requests.leaseUntil), lt(requests.createdAt, sql`now() - make_interval(secs => ${unclaimedAfter})`)),
        ),
      ),
    )
    .orderBy(asc(requests.createdAt))
    .limit(limit);
  const jobs: Job[] = stuckRequests.map((r) => ({ name: QUEUES.requestRun, data: { requestId: r.id } }));
  if (jobs.length >= limit) return jobs;

  // A cutout that keeps dying for half an hour is given up on; Reimagine still works without it.
  await db
    .update(uploads)
    .set({ cutoutStatus: "failed" })
    .where(and(eq(uploads.cutoutStatus, "pending"), lt(uploads.createdAt, sql`now() - interval '30 minutes'`)));
  const stuckCutouts = await db
    .select({ id: uploads.id })
    .from(uploads)
    .where(
      and(
        eq(uploads.status, "accepted"),
        eq(uploads.cutoutStatus, "pending"),
        isNull(uploads.deletedAt),
        lt(uploads.createdAt, sql`now() - interval '3 minutes'`),
      ),
    )
    .orderBy(asc(uploads.createdAt))
    .limit(limit - jobs.length);
  jobs.push(...stuckCutouts.map((u) => ({ name: QUEUES.uploadCutout, data: { uploadId: u.id } }) as Job));
  if (jobs.length >= limit) return jobs;

  const stuckDeletions = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.status, "deleting"), lt(users.deletionRequestedAt, sql`now() - interval '10 minutes'`)))
    .orderBy(asc(users.deletionRequestedAt))
    .limit(limit - jobs.length);
  jobs.push(...stuckDeletions.map((u) => ({ name: QUEUES.accountDelete, data: { userId: u.id } }) as Job));
  return jobs;
}

/** Restart stuck jobs (see findStuckJobs). Returns what was restarted. */
export async function recoverJobs(limit = 4): Promise<Job[]> {
  const jobs = await findStuckJobs(limit);
  for (const job of jobs) {
    console.warn(`[jobs] recovering ${job.name} ${singletonKey(job)}`);
    await dispatch(job);
  }
  return jobs;
}
