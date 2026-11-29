import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { balance } from "../src/credits/ledger";
import { closeDb, getDb, poolConfig } from "../src/db/client";
import { migrationUrl, runMigrations } from "../src/db/migrate";
import { requests, users } from "../src/db/schema";
import { type Env, env, productionProblems, readEnv } from "../src/env";
import { dispatch, findStuckJobs, setBackgroundRunner } from "../src/jobs";
import { pemFromEnv } from "../src/pem";
import { createRequest } from "../src/pipeline/requests";
import { runRequest } from "../src/pipeline/run";
import { processUpload, runCutout } from "../src/pipeline/uploads";
import { QUEUES, stopBoss } from "../src/queue";
import { SupabaseStorage } from "../src/storage/supabase";
import { fakeSupabaseStorage } from "./fake-supabase-storage";
import { portrait } from "./fixtures";
import { resetDatabase, setEnv, verifiedUser } from "./helpers";

beforeAll(async () => {
  setEnv({ MOCK_LIKENESS_FAIL_RATE: "0", MOCK_CLONE_RATE: "0", MOCK_CELEBRITY_RATE: "0", MOCK_UNSAFE_RATE: "0", HARMONIZE: "local" });
  await resetDatabase();
});

afterEach(() => {
  setBackgroundRunner(undefined);
  setEnv({ JOB_RUNNER: undefined });
});

afterAll(async () => {
  await stopBoss();
  await closeDb();
});

async function newRequest() {
  const u = await verifiedUser();
  const { upload } = await processUpload(u.id, await portrait());
  await runCutout(upload.id);
  const req = await createRequest(u.id, { uploadIds: [upload.id], presetId: "tropical-beach", mode: "reimagine" }, { enqueue: false });
  return { user: u, req };
}

const reload = async (id: string) => (await getDb().select().from(requests).where(eq(requests.id, id)))[0]!;

describe("job leases (serverless runs can die part way)", () => {
  it("lets only one of two simultaneous runs work on a request", async () => {
    const { req } = await newRequest();
    await Promise.all([runRequest(req.id), runRequest(req.id)]);
    const done = await reload(req.id);
    expect(done.status).toBe("complete");
    expect(done.attempts).toBe(1);
    expect(done.leaseUntil).toBeNull();
  });

  it("never clears a lease that a newer run took over", async () => {
    const { req } = await newRequest();
    const first = runRequest(req.id);
    // While the first run works, pretend its lease lapsed and a recovery run claimed the request.
    await new Promise((r) => setTimeout(r, 30));
    await getDb()
      .update(requests)
      .set({ attempts: sql`${requests.attempts} + 1`, leaseUntil: sql`now() + interval '60 seconds'` })
      .where(eq(requests.id, req.id));
    await first;
    const after = await reload(req.id);
    expect(after.attempts).toBe(2);
    expect(after.leaseUntil).not.toBeNull(); // the first run released only its own lease
  });

  it("finds requests whose run died, and leaves live ones alone", async () => {
    const { req } = await newRequest();
    await getDb()
      .update(requests)
      .set({ status: "generating", attempts: 1, leaseUntil: sql`now() + interval '60 seconds'` })
      .where(eq(requests.id, req.id));
    expect((await findStuckJobs(50)).some((j) => j.name === QUEUES.requestRun && j.data.requestId === req.id)).toBe(false);
    await getDb().update(requests).set({ leaseUntil: sql`now() - interval '1 second'` }).where(eq(requests.id, req.id));
    expect((await findStuckJobs(50)).some((j) => j.name === QUEUES.requestRun && j.data.requestId === req.id)).toBe(true);
    // A recovered run resumes and finishes.
    await runRequest(req.id);
    const done = await reload(req.id);
    expect(done.status).toBe("complete");
    expect(done.attempts).toBe(2);
  });

  it("only steps in for unclaimed requests sooner when jobs run inline", async () => {
    const { req } = await newRequest();
    await getDb().update(requests).set({ createdAt: sql`now() - interval '2 minutes'` }).where(eq(requests.id, req.id));
    const stuck = async () => (await findStuckJobs(50)).some((j) => j.name === QUEUES.requestRun && j.data.requestId === req.id);
    expect(await stuck()).toBe(false); // queue mode: the worker may just be busy
    setEnv({ JOB_RUNNER: "inline" });
    expect(await stuck()).toBe(true);
  });

  it("gives up with a refund after too many interrupted runs", async () => {
    const { user, req } = await newRequest();
    const before = await balance(user.id);
    await getDb()
      .update(requests)
      .set({ status: "generating", attempts: env().MAX_REQUEST_ATTEMPTS, leaseUntil: sql`now() - interval '1 second'` })
      .where(eq(requests.id, req.id));
    await runRequest(req.id);
    const done = await reload(req.id);
    expect(done.status).toBe("failed");
    expect(done.refundedAt).toBeTruthy();
    expect(await balance(user.id)).toBe((before ?? 0) + req.creditsCharged);
  });
});

describe("inline jobs (JOB_RUNNER=inline, as on Vercel)", () => {
  it("runs a new request through the background runner instead of the queue", async () => {
    setEnv({ JOB_RUNNER: "inline" });
    const tasks: (() => Promise<void>)[] = [];
    setBackgroundRunner((task) => tasks.push(task));
    const u = await verifiedUser();
    const { upload } = await processUpload(u.id, await portrait());
    // The upload's cutout job went to the runner too.
    expect(tasks).toHaveLength(1);
    await tasks.shift()!();
    const req = await createRequest(u.id, { uploadIds: [upload.id], presetId: "tropical-beach", mode: "exact" });
    expect(tasks).toHaveLength(1);
    await tasks.shift()!();
    expect((await reload(req.id)).status).toBe("complete");
  });

  it("deletes an account through the runner", async () => {
    setEnv({ JOB_RUNNER: "inline" });
    const tasks: (() => Promise<void>)[] = [];
    setBackgroundRunner((task) => tasks.push(task));
    const u = await verifiedUser();
    await dispatch({ name: QUEUES.accountDelete, data: { userId: u.id } });
    await tasks.shift()!();
    expect(await getDb().select().from(users).where(eq(users.id, u.id))).toHaveLength(0);
  });
});

describe("database lock-down for Supabase's Data API", () => {
  it("has row level security on every table in the public schema", async () => {
    const res = await getDb().execute(sql`select tablename from pg_tables where schemaname = 'public' and not rowsecurity`);
    // Add new tables to drizzle/0002_rls_lockdown.sql's pattern: ALTER TABLE ... ENABLE ROW LEVEL SECURITY.
    expect(res.rows.map((r) => r.tablename)).toEqual([]);
  });

  it("still lets the app (the tables' owner) read and write", async () => {
    const u = await verifiedUser();
    expect(u.status).toBe("active");
  });
});

describe("database connection settings", () => {
  it("encrypts hosted connections even when the URL says sslmode=require", () => {
    const c = poolConfig("postgres://postgres.abc:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres?sslmode=require&supa=base-pooler.x");
    expect(c.ssl).toEqual({ rejectUnauthorized: false });
    expect(c.connectionString).not.toContain("sslmode");
    expect(c.connectionString).toContain("supa=base-pooler.x");
  });

  it("verifies the server certificate when a CA is given", () => {
    const ca = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----";
    setEnv({ DATABASE_CA_CERT: Buffer.from(ca).toString("base64") });
    try {
      const c = poolConfig("postgres://u:p@db.example.com:5432/postgres");
      expect(c.ssl).toEqual({ rejectUnauthorized: true, ca: `${ca}\n` });
    } finally {
      setEnv({ DATABASE_CA_CERT: undefined });
    }
  });

  it("skips TLS for local databases and honors sslmode=disable", () => {
    expect(poolConfig("postgres://app:app@localhost:5432/app").ssl).toBe(false);
    expect(poolConfig("postgres://u:p@db.example.com/x?sslmode=disable").ssl).toBe(false);
  });

  it("explains a URL that won't parse", () => {
    expect(() => poolConfig("postgres://u:p#w@host/db")).toThrow(/URL-encode/);
  });
});

describe("migrations", () => {
  it("run through Supabase's session pooler when the app uses the transaction pooler", () => {
    const saved = process.env.DATABASE_URL;
    try {
      setEnv({ DATABASE_URL: "postgres://postgres.abc:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres" });
      expect(migrationUrl()).toBe("postgres://postgres.abc:pw@aws-0-us-east-1.pooler.supabase.com:5432/postgres");
      setEnv({ DATABASE_MIGRATION_URL: "postgres://u:p@db.example.com:5432/x" });
      expect(migrationUrl()).toBe("postgres://u:p@db.example.com:5432/x");
    } finally {
      setEnv({ DATABASE_URL: saved, DATABASE_MIGRATION_URL: undefined });
    }
    expect(migrationUrl()).toBe(saved);
  });

  it("can run twice at once (deploys take turns) and again with nothing to do", async () => {
    await Promise.all([runMigrations(), runMigrations()]);
    await runMigrations();
  });
});

describe("PEM values from environment variables", () => {
  const pem = "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----";
  it("accepts PEM text, escaped newlines and base64", () => {
    expect(pemFromEnv(pem)).toBe(`${pem}\n`);
    expect(pemFromEnv(pem.replace(/\n/g, "\\n"))).toBe(`${pem}\n`);
    expect(pemFromEnv(Buffer.from(pem).toString("base64"))).toBe(`${pem}\n`);
    expect(() => pemFromEnv("not a pem")).toThrow();
  });
});

describe("production readiness on Vercel", () => {
  /** Parse the environment as a Vercel function would see it, then put everything back. */
  const asVercel = (vars: Record<string, string | undefined>): Env => {
    const keys = ["VERCEL", ...Object.keys(vars), "DATABASE_URL"];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    setEnv({ VERCEL: "1", ...vars });
    try {
      return readEnv();
    } finally {
      setEnv(saved);
    }
  };

  it("defaults to inline jobs and names what's missing", () => {
    const e = asVercel({});
    expect(e.JOB_RUNNER).toBe("inline");
    expect(e.DATABASE_POOL_MAX).toBe(5);
    const problems = productionProblems(e).join("\n");
    expect(problems).toMatch(/BETTER_AUTH_SECRET/);
    expect(problems).toMatch(/STORAGE_DRIVER=local can't work on Vercel/);
    expect(problems).toMatch(/EMAIL_DRIVER=resend/);
    expect(problems).toMatch(/CRON_SECRET/);
    expect(problems).toMatch(/C2PA_CERT_PEM/);
    expect(problems).toMatch(/DATABASE_URL must point at your hosted database/);
    expect(problems).toMatch(/FACE_DRIVER=mock is not allowed/);
    expect(problems).not.toMatch(/STORAGE_SECRET/); // the fix there is a different storage driver
  });

  it("wants a real sender address for Resend", () => {
    const e = asVercel({ EMAIL_DRIVER: "resend", RESEND_API_KEY: "re_x" });
    expect(productionProblems(e).join("\n")).toMatch(/EMAIL_FROM must use a domain you verified in Resend/);
  });

  it("accepts a complete demo setup with mocks allowed", () => {
    const e = asVercel({
      ALLOW_MOCK_DRIVERS_IN_PRODUCTION: "true",
      BETTER_AUTH_SECRET: "x".repeat(40),
      DATABASE_URL: "postgres://postgres.abc:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres",
      STORAGE_DRIVER: "supabase",
      SUPABASE_URL: "https://abc.supabase.co",
      SUPABASE_SECRET_KEY: "sb_secret_x",
      EMAIL_DRIVER: "resend",
      RESEND_API_KEY: "re_x",
      EMAIL_FROM: "Elsewhere <onboarding@resend.dev>",
      CRON_SECRET: "c".repeat(32),
      C2PA_DEV_CERTS: "true",
    });
    expect(productionProblems(e)).toEqual([]);
  });

  it("picks up the variables Supabase's Vercel integration syncs", () => {
    const e = asVercel({
      DATABASE_URL: undefined,
      POSTGRES_URL: "postgres://postgres.abc:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres?sslmode=require",
      SUPABASE_URL: undefined,
      NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co",
      SUPABASE_SECRET_KEY: undefined,
      SUPABASE_SERVICE_ROLE_KEY: "legacy-service-role",
    });
    expect(e.DATABASE_URL).toContain("pooler.supabase.com:6543");
    expect(e.SUPABASE_URL).toBe("https://abc.supabase.co");
    expect(e.SUPABASE_SECRET_KEY).toBe("legacy-service-role");
  });

  it("builds the app URL from Vercel's variables unless APP_URL is set", () => {
    const prod = { APP_URL: undefined, VERCEL_ENV: "production", VERCEL_PROJECT_PRODUCTION_URL: "elsewhere.example" };
    expect(asVercel(prod).APP_URL).toBe("https://elsewhere.example");
    const preview = {
      APP_URL: undefined,
      VERCEL_ENV: "preview",
      VERCEL_BRANCH_URL: "app-git-x.vercel.app",
      VERCEL_URL: "app-abc.vercel.app",
    };
    expect(asVercel(preview).APP_URL).toBe("https://app-git-x.vercel.app");
    expect(asVercel({ ...prod, APP_URL: "https://photos.example.com/" }).APP_URL).toBe("https://photos.example.com");
  });
});

describe("Supabase Storage driver", () => {
  const withFake = async (fn: (s: SupabaseStorage, fake: ReturnType<typeof fakeSupabaseStorage>) => Promise<void>) => {
    setEnv({ SUPABASE_URL: "https://project.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_test", SUPABASE_STORAGE_BUCKET: "app-private" });
    try {
      const fake = fakeSupabaseStorage();
      await fn(new SupabaseStorage({ fetch: fake.fetch }), fake);
    } finally {
      setEnv({ SUPABASE_URL: undefined, SUPABASE_SECRET_KEY: undefined, SUPABASE_STORAGE_BUCKET: undefined });
    }
  };

  it("creates a private bucket once", () =>
    withFake(async (s, fake) => {
      expect(await s.ensureBucket()).toBe("created");
      expect(fake.buckets.get("app-private")?.public).toBe(false);
      expect(await s.ensureBucket()).toBe("exists");
    }));

  it("stores, reads, signs and deletes objects with the secret key", () =>
    withFake(async (s, fake) => {
      await s.ensureBucket();
      await s.put("users/u1/uploads/a/original.jpg", Buffer.from("one"), "image/jpeg");
      await s.put("users/u1/uploads/a/original.jpg", Buffer.from("two"), "image/jpeg"); // overwrite
      expect((await s.get("users/u1/uploads/a/original.jpg")).toString()).toBe("two");
      expect(await s.exists("users/u1/uploads/a/original.jpg")).toBe(true);
      expect(await s.exists("users/u1/nope.jpg")).toBe(false);
      const url = await s.signedUrl("users/u1/uploads/a/original.jpg", { expiresInSeconds: 120, downloadName: 'my "photo".jpg' });
      expect(url).toMatch(
        /^https:\/\/project\.supabase\.co\/storage\/v1\/object\/sign\/app-private\/users\/u1\/uploads\/a\/original\.jpg\?token=fake-120&download=/,
      );
      expect(url).not.toContain('"');
      await s.delete("users/u1/uploads/a/original.jpg");
      expect(await s.exists("users/u1/uploads/a/original.jpg")).toBe(false);
      expect(fake.calls.every((c) => c.headers.apikey === "sb_secret_test")).toBe(true);
    }));

  it("deletes a whole user folder, nested levels and all, and nothing else", () =>
    withFake(async (s, fake) => {
      await s.ensureBucket();
      const keys = [
        "users/u1/selfies/v1.jpg",
        "users/u1/uploads/a/original.jpg",
        "users/u1/uploads/a/reference.jpg",
        "users/u1/results/r1/full.jpg",
        "users/u10/results/r2/full.jpg",
        "liveness-mock/mock-1.created",
        "liveness-mock/mock-1.capture",
        "liveness-mock/mock-2.created",
      ];
      for (const k of keys) await s.put(k, Buffer.from(k), "application/octet-stream");
      expect(await s.deletePrefix("users/u1/")).toBe(4);
      expect([...fake.objects.keys()].sort()).toEqual(
        [
          "liveness-mock/mock-1.capture",
          "liveness-mock/mock-1.created",
          "liveness-mock/mock-2.created",
          "users/u10/results/r2/full.jpg",
        ].map((k) => `app-private/${k}`),
      );
      // A prefix that ends mid-name matches names that start with it.
      expect(await s.deletePrefix("liveness-mock/mock-1")).toBe(2);
      expect(await s.exists("liveness-mock/mock-2.created")).toBe(true);
    }));

  it("pages through folders bigger than one listing", () =>
    withFake(async (s) => {
      await s.ensureBucket();
      for (let i = 0; i < 1203; i++) await s.put(`users/u2/candidates/r/${String(i).padStart(4, "0")}.png`, Buffer.from("x"), "image/png");
      expect(await s.deletePrefix("users/u2/")).toBe(1203);
    }));
});
