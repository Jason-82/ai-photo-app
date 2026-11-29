import { PgBoss } from "pg-boss";
import { poolConfig } from "../db/client";
import { env } from "../env";

export const QUEUES = {
  /** Run the generation pipeline for one request (steps 2-6, or a refinement). */
  requestRun: "request-run",
  /** Cut the verified user out of an accepted upload (step 2, done at upload time). */
  uploadCutout: "upload-cutout",
  /** Delete an account and everything it owns. */
  accountDelete: "account-delete",
  /** Retention sweeps: temp images (24 h), inactive face data (12 months), old takedown records. */
  retentionSweep: "retention-sweep",
  /** Alert staff about takedowns nearing their 48-hour deadline. */
  takedownWatch: "takedown-watch",
  /** Restart jobs whose run died part way (see jobs/index.ts recoverJobs). */
  jobsRecover: "jobs-recover",
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

type Holder = { boss?: Promise<PgBoss>; role?: "worker" | "client" };
const g = globalThis as unknown as { __appBoss?: Holder };
g.__appBoss ??= {};
const holder = g.__appBoss;

async function start(role: "worker" | "client"): Promise<PgBoss> {
  // The same connection settings (TLS included) as the app's own pool.
  const { connectionString, ssl } = poolConfig(env().DATABASE_URL);
  const boss = new PgBoss({
    connectionString,
    ssl,
    max: role === "worker" ? 10 : 3,
    // Only workers run maintenance and cron; the web app just enqueues.
    supervise: role === "worker",
    schedule: role === "worker",
    migrate: true,
  });
  boss.on("error", (err) => console.error("[queue] error", err));
  await boss.start();
  for (const name of Object.values(QUEUES)) {
    await boss.createQueue(name, {
      retryLimit: name === QUEUES.requestRun ? 2 : 3,
      retryDelay: 5,
      retryBackoff: true,
      expireInSeconds: name === QUEUES.accountDelete ? 3600 : 600,
      deleteAfterSeconds: 7 * 86400,
    });
  }
  return boss;
}

export function getBoss(role: "worker" | "client" = "client"): Promise<PgBoss> {
  if (!holder.boss) {
    holder.role = role;
    holder.boss = start(role).catch((err) => {
      holder.boss = undefined;
      throw err;
    });
  }
  return holder.boss;
}

export async function enqueue(
  name: QueueName,
  data: object,
  opts: { singletonKey?: string; startAfter?: number } = {},
): Promise<string | null> {
  const boss = await getBoss();
  return boss.send(name, data, { singletonKey: opts.singletonKey, startAfter: opts.startAfter });
}

export async function stopBoss(): Promise<void> {
  const b = holder.boss;
  holder.boss = undefined;
  if (b) await (await b).stop({ graceful: true });
}
