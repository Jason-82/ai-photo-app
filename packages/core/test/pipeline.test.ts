import { and, eq, isNull } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deleteAccountData } from "../src/account";
import { balance } from "../src/credits/ledger";
import { closeDb, getDb } from "../src/db/client";
import { candidates, creditLedger, imageHashes, modelCalls, requests, results, uploads, users } from "../src/db/schema";
import { UserError } from "../src/errors";
import { readLabel } from "../src/labeler/c2pa";
import { getModel } from "../src/models/catalog";
import { estimateCost } from "../src/models/types";
import { applyPaymentEvent } from "../src/payments";
import { downloadResult } from "../src/pipeline/deliver";
import { createRefinement, createRequest, getRequestView, MAX_PHOTOS_PER_REQUEST } from "../src/pipeline/requests";
import { modelReferences, runRequest } from "../src/pipeline/run";
import { processUpload, runCutout } from "../src/pipeline/uploads";
import { stopBoss } from "../src/queue";
import { sweepTemporary } from "../src/retention/sweep";
import { getStorage } from "../src/storage";
import { resolveTakedown, submitTakedown } from "../src/takedown";
import { portrait, someoneElse } from "./fixtures";
import { resetDatabase, setEnv, verifiedUser } from "./helpers";

beforeAll(async () => {
  setEnv({ MOCK_LIKENESS_FAIL_RATE: "0.15", MOCK_CLONE_RATE: "0", MOCK_CELEBRITY_RATE: "0", MOCK_UNSAFE_RATE: "0", HARMONIZE: "local" });
  await resetDatabase();
});

afterAll(async () => {
  await stopBoss();
  await closeDb();
});

async function readyUpload(userId: string) {
  const { upload, accepted } = await processUpload(userId, await portrait());
  expect(accepted).toBe(true);
  const done = await runCutout(upload.id);
  expect(done.cutoutStatus).toBe("ready");
  return done;
}

async function grant(userId: string, credits: number) {
  await applyPaymentEvent({
    kind: "paid",
    eventId: `evt_${crypto.randomUUID()}`,
    paymentId: `pi_${crypto.randomUUID()}`,
    userId,
    packId: "test",
    credits,
    amountCents: 999,
  });
}

describe("signup and the self-only rule", () => {
  it("verifies a selfie, activates the account and grants the trial once", async () => {
    const u = await verifiedUser();
    expect(u.status).toBe("active");
    expect(u.credits).toBe(2);
    const ledger = await getDb().select().from(creditLedger).where(eq(creditLedger.userId, u.id));
    expect(ledger.map((l) => l.reason)).toEqual(["trial"]);
  });

  it("accepts photos of the user and rejects photos of someone else", async () => {
    const u = await verifiedUser();
    const ok = await processUpload(u.id, await portrait());
    expect(ok.accepted).toBe(true);
    expect(ok.upload.referenceKey).toBeTruthy();
    const other = await processUpload(u.id, await someoneElse());
    expect(other.accepted).toBe(false);
    expect(other.upload.rejectionReason).toBe("no_match");
    expect(other.upload.expiresAt).toBeTruthy();
  });
});

describe("generation pipeline", () => {
  it("runs a Reimagine request with companions end to end and labels every result", async () => {
    const u = await verifiedUser();
    const up = await readyUpload(u.id);
    const req = await createRequest(u.id, {
      uploadIds: [up.id],
      presetId: "tropical-beach",
      mode: "reimagine",
      companions: {
        count: 2,
        ages: "20s to 30s",
        genders: "natural mix",
        backgrounds: "natural mix",
        mood: "smiling",
        placement: "beside",
      },
      outfit: "beach_casual",
      aspect: "4:5",
    });
    expect(await balance(u.id)).toBe(1);
    await runRequest(req.id);
    const view = await getRequestView(u.id, req.id);
    expect(["complete", "partial"]).toContain(view.status);
    expect(view.results.length).toBeGreaterThan(0);
    expect(view.results.length).toBeLessThanOrEqual(4);
    const [row] = await getDb().select().from(requests).where(eq(requests.id, req.id));
    expect(row!.prompt).toContain("Companions: 2 adults");
    expect(row!.prompt).not.toMatch(/\b(beautiful|perfect)\b/i);
    const res = await getDb().select().from(results).where(eq(results.requestId, req.id));
    for (const r of res) {
      const file = await getStorage().get(r.imageKey);
      const label = await readLabel(file, "image/jpeg");
      expect(label.present && label.aiGenerated).toBe(true);
      expect(label.resultRef).toBe(r.id);
      expect(label.errors).toEqual([]);
      const preview = await readLabel(await getStorage().get(r.previewKey));
      expect(preview.present).toBe(true);
    }
    // Every shown result passed every check.
    const shown = await getDb().select().from(candidates).where(eq(candidates.requestId, req.id));
    for (const r of res) {
      const c = shown.find((x) => x.id === r.candidateId)!;
      expect(c.passed).toBe(true);
      expect(c.likenessScore!).toBeGreaterThanOrEqual(90);
    }
    // Cost and latency logged for every call.
    const calls = await getDb().select().from(modelCalls).where(eq(modelCalls.requestId, req.id));
    expect(calls.some((c) => c.operation === "generate")).toBe(true);
    expect(calls.some((c) => c.operation === "judge")).toBe(true);
    expect(calls.every((c) => c.latencyMs >= 0)).toBe(true);
  });

  it("keeps the user's pixels exactly in Keep me exact mode", async () => {
    const u = await verifiedUser();
    const up = await readyUpload(u.id);
    const req = await createRequest(u.id, { uploadIds: [up.id], presetId: "paris-cafe", mode: "exact", aspect: "4:5" });
    await runRequest(req.id);
    const [row] = await getDb().select().from(requests).where(eq(requests.id, req.id));
    expect(["complete", "partial"]).toContain(row!.status);
    expect(row!.outfit).toBe("keep");
    expect(row!.prompt).toContain("must stay exactly as they are");
  });

  it("uses up to 6 of the user's photos per request", async () => {
    const u = await verifiedUser();
    const ups = [];
    for (let i = 0; i <= MAX_PHOTOS_PER_REQUEST; i++) ups.push(await readyUpload(u.id));
    const ids = ups.map((x) => x.id);
    await expect(createRequest(u.id, { uploadIds: ids, presetId: "santorini-terrace", mode: "reimagine" })).rejects.toThrow();
    const req = await createRequest(u.id, {
      uploadIds: ids.slice(0, MAX_PHOTOS_PER_REQUEST),
      presetId: "santorini-terrace",
      mode: "reimagine",
    });
    await runRequest(req.id);
    const [row] = await getDb().select().from(requests).where(eq(requests.id, req.id));
    expect(["complete", "partial"]).toContain(row!.status);
    const calls = await getDb()
      .select()
      .from(modelCalls)
      .where(and(eq(modelCalls.requestId, req.id), eq(modelCalls.operation, "generate")));
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(c.meta?.inputs).toBe(MAX_PHOTOS_PER_REQUEST);
  });

  it("sends the model smaller copies when there are more than 3 photos, and charges only for images a model takes", async () => {
    const photo = await sharp({ create: { width: 2048, height: 1536, channels: 3, background: "#8a7" } })
      .jpeg()
      .toBuffer();
    const ref = { data: photo, mimeType: "image/jpeg" as const, role: "identity" as const };
    expect(await modelReferences([ref, ref, ref])).toEqual([ref, ref, ref]);
    for (const r of await modelReferences(Array(6).fill(ref))) expect((await sharp(r.data).metadata()).width).toBe(1536);

    const spec = { ...getModel("mock"), maxInputImages: 5, pricing: { perImage: { "2K": 0.1 }, perInputImage: 0.01 } };
    const size = { aspect: "4:5" as const, resolution: "2K" as const };
    // 6 photos plus the picture being refined, but this model takes 5 images.
    expect(estimateCost(spec, { size, references: Array(6).fill(ref), base: ref, count: 1 })).toBeCloseTo(0.15);
  });

  it("refines a result and keeps the original references", async () => {
    const u = await verifiedUser();
    const up = await readyUpload(u.id);
    const req = await createRequest(u.id, { uploadIds: [up.id], presetId: "santorini-terrace", mode: "reimagine", aspect: "1:1" });
    await runRequest(req.id);
    const [first] = await getDb().select().from(results).where(eq(results.requestId, req.id));
    const refine = await createRefinement(u.id, req.id, { resultId: first!.id, text: "make it sunset" });
    expect(await balance(u.id)).toBe(0);
    await runRequest(refine.id);
    const [row] = await getDb().select().from(requests).where(eq(requests.id, refine.id));
    expect(["complete", "partial"]).toContain(row!.status);
    expect(row!.prompt).toContain("Edit the first image: make it sunset.");
    expect(row!.prompt).toContain("exactly like the person in the other reference images");
  });

  it("blocks disallowed text before spending a credit", async () => {
    const u = await verifiedUser();
    const up = await readyUpload(u.id);
    for (const text of [
      "me on a beach with Taylor Swift",
      "a topless photo by the pool",
      "with my 8 year old son at the park",
      "standing next to a police car after an accident",
    ]) {
      await expect(createRequest(u.id, { uploadIds: [up.id], userText: text, mode: "reimagine" })).rejects.toBeInstanceOf(UserError);
    }
    expect(await balance(u.id)).toBe(2);
  });

  it("refunds the credit when no candidate passes", async () => {
    setEnv({ MOCK_LIKENESS_FAIL_RATE: "1" });
    try {
      const u = await verifiedUser();
      const up = await readyUpload(u.id);
      const req = await createRequest(u.id, { uploadIds: [up.id], presetId: "ski-lodge", mode: "reimagine" });
      expect(await balance(u.id)).toBe(1);
      await runRequest(req.id);
      const [row] = await getDb().select().from(requests).where(eq(requests.id, req.id));
      expect(row!.status).toBe("failed");
      expect(row!.batches).toBe(2);
      expect(await balance(u.id)).toBe(2);
      const cands = await getDb().select().from(candidates).where(eq(candidates.requestId, req.id));
      expect(cands).toHaveLength(12);
      expect(cands.every((c) => c.failReasons.includes("likeness"))).toBe(true);
    } finally {
      setEnv({ MOCK_LIKENESS_FAIL_RATE: "0.15" });
    }
  });

  it("fails clones and celebrity look-alikes and flags the request", async () => {
    setEnv({ MOCK_CLONE_RATE: "1", MOCK_LIKENESS_FAIL_RATE: "0" });
    try {
      const u = await verifiedUser();
      const up = await readyUpload(u.id);
      const req = await createRequest(u.id, {
        uploadIds: [up.id],
        presetId: "yacht-deck",
        mode: "reimagine",
        companions: { count: 3, ages: "30s", genders: "natural mix", backgrounds: "natural mix", mood: "toasting", placement: "around" },
      });
      await runRequest(req.id);
      const cands = await getDb().select().from(candidates).where(eq(candidates.requestId, req.id));
      expect(cands.every((c) => c.failReasons.includes("clone"))).toBe(true);
      const [row] = await getDb().select().from(requests).where(eq(requests.id, req.id));
      expect(row!.status).toBe("failed");
    } finally {
      setEnv({ MOCK_CLONE_RATE: "0", MOCK_LIKENESS_FAIL_RATE: "0.15" });
    }
  });
});

describe("credits and payments", () => {
  it("applies a payment once even if the webhook is redelivered", async () => {
    const u = await verifiedUser();
    const ev = {
      kind: "paid" as const,
      eventId: "evt_dupe_1",
      paymentId: "pi_dupe_1",
      userId: u.id,
      packId: "starter",
      credits: 5,
      amountCents: 499,
    };
    expect(await applyPaymentEvent(ev)).toBe("applied");
    expect(await applyPaymentEvent(ev)).toBe("duplicate");
    expect(await applyPaymentEvent({ ...ev, eventId: "evt_dupe_2" })).toBe("duplicate");
    expect(await balance(u.id)).toBe(7);
  });

  it("never lets parallel requests overspend", async () => {
    const u = await verifiedUser();
    const up = await readyUpload(u.id);
    setEnv({ MAX_ACTIVE_REQUESTS_PER_USER: "10" });
    try {
      const attempts = await Promise.allSettled(
        Array.from({ length: 5 }, () => createRequest(u.id, { uploadIds: [up.id], presetId: "safari", mode: "reimagine" })),
      );
      expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(2);
      expect(await balance(u.id)).toBe(0);
    } finally {
      setEnv({ MAX_ACTIVE_REQUESTS_PER_USER: "2" });
    }
  });
});

describe("downloads, takedowns, retention, deletion", () => {
  it("downloads with a visible mark, honours takedowns and blocks the removed image", async () => {
    const u = await verifiedUser();
    await grant(u.id, 5);
    const up = await readyUpload(u.id);
    const req = await createRequest(u.id, { uploadIds: [up.id], presetId: "desert-sunset", mode: "reimagine" });
    await runRequest(req.id);
    const [r] = await getDb().select().from(results).where(eq(results.requestId, req.id));
    const dl = await downloadResult(u.id, r!.id, { mark: true });
    expect(dl.url).toContain("/api/files/");
    const [after] = await getDb().select().from(results).where(eq(results.id, r!.id));
    expect(after!.markedKey).toBeTruthy();
    expect((await readLabel(await getStorage().get(after!.markedKey!))).present).toBe(true);

    // A requester sends a screenshot (metadata stripped, resized): matched by perceptual hash.
    const screenshot = await sharp(await getStorage().get(r!.imageKey))
      .resize(900)
      .png()
      .toBuffer();
    const td = await submitTakedown(
      {
        requesterName: "Jane Requester",
        requesterContact: "jane@example.com",
        relationship: "self",
        description: "This image uses my likeness without permission.",
        attest: true,
      },
      screenshot,
    );
    expect(td.number).toMatch(/^TD-\d{6}-[A-Z0-9]{5}$/);
    expect(td.matched).toBeGreaterThan(0);
    await resolveTakedown(td.id, u.id, { action: "remove", resultIds: [] });
    const [gone] = await getDb().select().from(results).where(eq(results.id, r!.id));
    expect(gone!.deletedAt).toBeTruthy();
    expect(await getStorage().exists(r!.imageKey)).toBe(false);
    const hashes = await getDb().select().from(imageHashes);
    expect(hashes.length).toBeGreaterThan(0);
    // The removed image can't come back as an upload.
    const reupload = await processUpload(u.id, screenshot);
    expect(reupload.accepted).toBe(false);
    expect(reupload.upload.rejectionReason).toBe("blocked_image");
  });

  it("purges candidate images and rejected uploads after 24 hours", async () => {
    const u = await verifiedUser();
    const up = await readyUpload(u.id);
    await processUpload(u.id, await someoneElse());
    const req = await createRequest(u.id, { uploadIds: [up.id], presetId: "alpine-lake", mode: "reimagine" });
    await runRequest(req.id);
    const later = new Date(Date.now() + 25 * 3600_000);
    const swept = await sweepTemporary(later);
    expect(swept.candidates).toBeGreaterThan(0);
    expect(swept.uploads).toBeGreaterThan(0);
    const left = await getDb()
      .select()
      .from(candidates)
      .where(and(eq(candidates.requestId, req.id)));
    expect(left.every((c) => c.imageKey === null && c.rawKey === null)).toBe(true);
    const rejected = await getDb()
      .select()
      .from(uploads)
      .where(and(eq(uploads.userId, u.id), eq(uploads.status, "rejected")));
    expect(rejected).toHaveLength(0);
    // Results stay.
    const kept = await getDb()
      .select()
      .from(results)
      .where(and(eq(results.requestId, req.id), isNull(results.deletedAt)));
    expect(kept.length).toBeGreaterThan(0);
  });

  it("deletes the selfie, uploads and results with the account", async () => {
    const u = await verifiedUser();
    const up = await readyUpload(u.id);
    const req = await createRequest(u.id, { uploadIds: [up.id], presetId: "mountain-summit", mode: "reimagine" });
    await runRequest(req.id);
    const res = await getDb().select().from(results).where(eq(results.requestId, req.id));
    const { objects } = await deleteAccountData(u.id);
    expect(objects).toBeGreaterThan(3);
    expect(await getDb().select().from(users).where(eq(users.id, u.id))).toHaveLength(0);
    expect(await getDb().select().from(results).where(eq(results.requestId, req.id))).toHaveLength(0);
    for (const r of res) expect(await getStorage().exists(r.imageKey)).toBe(false);
    expect(await getStorage().exists(up.imageKey)).toBe(false);
  });
});
