import { mkdirSync, writeFileSync } from "node:fs";
import { RekognitionClient } from "@aws-sdk/client-rekognition";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { setPassMark } from "../src/account";
import { candidateReview } from "../src/admin";
import { setFaceServiceForTests } from "../src/checks";
import { MockFaceService } from "../src/checks/mock";
import { RekognitionAccessError, RekognitionFaceService } from "../src/checks/rekognition";
import type { FaceService } from "../src/checks/types";
import { grainByDefault, PHOTO_STYLE_KEYS, PHOTO_STYLES, type PhotoStyle } from "../src/content/photo-options";
import { bestOfComparisons } from "../src/content/policy";
import { buildPrompt, castFor, expressionFor, framingFor, momentFor, pictureLines, resolveStyle } from "../src/content/prompt-template";
import { balance } from "../src/credits/ledger";
import { closeDb, getDb } from "../src/db/client";
import { type CompanionSettings, candidates, requests, results, users } from "../src/db/schema";
import { type Env, productionProblems, readEnv, rootPath } from "../src/env";
import { finishPhoto } from "../src/images/finish";
import { addVisibleMark, visibleMarkSvg } from "../src/images/mark";
import { readLabel } from "../src/labeler/c2pa";
import { comparePlan, getModel, modelLabel, modelSetupProblems, resetCatalogForTests } from "../src/models/catalog";
import { downloadResult } from "../src/pipeline/deliver";
import { assertFaceChecksAllowed, cropAroundFace, resetFaceCheckAccessForTests, verifiedPhotoReferences } from "../src/pipeline/likeness";
import { createRequest } from "../src/pipeline/requests";
import { generateRequestFor, picturePromptLines, runRequest, sceneFromPreset } from "../src/pipeline/run";
import { rankScore, scoreCandidate } from "../src/pipeline/score";
import { clampPassMark, defaultPassMark, pipelineSettings } from "../src/pipeline/settings";
import { processUpload, runCutout } from "../src/pipeline/uploads";
import { stopBoss } from "../src/queue";
import { getStorage, keys } from "../src/storage";
import { portrait } from "./fixtures";
import { resetDatabase, setEnv, verifiedUser } from "./helpers";

beforeAll(async () => {
  setEnv({ MOCK_LIKENESS_FAIL_RATE: "0", MOCK_CLONE_RATE: "0", MOCK_CELEBRITY_RATE: "0", MOCK_UNSAFE_RATE: "0", HARMONIZE: "local" });
  await resetDatabase();
});

afterEach(() => {
  setFaceServiceForTests(undefined);
  vi.restoreAllMocks();
});

afterAll(async () => {
  await stopBoss();
  await closeDb();
});

const face = { left: 0.4, top: 0.3, width: 0.1, height: 0.12 };
const other = { left: 0.7, top: 0.35, width: 0.08, height: 0.1 };
const alone: CompanionSettings = { count: 0, ages: "", genders: "", backgrounds: "", mood: "", placement: "beside" };
/** A preset row as the prompt builder sees it (the Tokyo street scene). */
const TOKYO = {
  scene: "a busy Tokyo street at night with neon signs",
  timeOfDay: "night",
  lighting: "neon signs and street lights",
  cameraStyle: "low-light street photo",
} as Parameters<typeof sceneFromPreset>[0];

/** A face service that answers from a function; everything else finds one adult face and nothing unsafe. */
function fakeFaces(similarity: (source: Buffer, target: Buffer) => number): FaceService {
  return {
    provider: "fake",
    detectFaces: async () => [{ box: face, confidence: 99, ageLow: 30, ageHigh: 38 }],
    compareFaces: async (source, target) => ({ sourceFaceFound: true, faces: [{ box: face, similarity: similarity(source, target) }] }),
    moderate: async () => [],
    recognizeCelebrities: async () => [],
  };
}

async function newRequest(opts: { passMark?: number } = {}) {
  const u = await verifiedUser();
  if (opts.passMark !== undefined) await setPassMark(u.id, opts.passMark);
  const { upload } = await processUpload(u.id, await portrait());
  await runCutout(upload.id);
  const req = await createRequest(u.id, { uploadIds: [upload.id], presetId: "tropical-beach", mode: "reimagine" }, { enqueue: false });
  return { user: u, req };
}

const reload = async (id: string) => (await getDb().select().from(requests).where(eq(requests.id, id)))[0]!;

describe("face score against several references (the Face Check Spec)", () => {
  it("keeps each face's best match across references, matching faces by position", () => {
    const nudged = { ...face, left: 0.402 };
    const merged = bestOfComparisons([
      {
        sourceFaceFound: true,
        faces: [
          { box: face, similarity: 97.1 },
          { box: other, similarity: 3 },
        ],
      },
      {
        sourceFaceFound: true,
        faces: [
          { box: nudged, similarity: 99.4 },
          { box: other, similarity: 41 },
        ],
      },
      { sourceFaceFound: false, faces: [] },
    ]);
    expect(merged).toEqual([
      { box: face, similarity: 99.4 },
      { box: other, similarity: 41 },
    ]);
    expect(bestOfComparisons([{ sourceFaceFound: true, faces: [] }])).toEqual([]);
  });

  it("compares the picture with the selfie and every reference, and the best match counts", async () => {
    const [image, selfie, refA, refB] = await Promise.all([
      portrait({ hue: "#a86" }),
      portrait(),
      portrait({ hue: "#876" }),
      portrait({ hue: "#678" }),
    ]);
    const seen: Buffer[] = [];
    setFaceServiceForTests(
      fakeFaces((source) => {
        seen.push(source);
        return source === refB ? 99.6 : 96;
      }),
    );
    const settings = { ...pipelineSettings(), likenessThreshold: 99 };
    const input = { image, selfie, sceneDescription: "a beach", tags: [], companions: alone, settings, skipJudge: true };
    const withRefs = await scoreCandidate({ ...input, references: [refA, refB] });
    expect(seen).toEqual([selfie, refA, refB]);
    expect(withRefs.likeness).toBe(99.6);
    expect(withRefs.passed).toBe(true);
    // With the selfie alone, 96 is under the pass mark.
    const selfieOnly = await scoreCandidate(input);
    expect(selfieOnly.reasons).toContain("likeness");
  });
});

describe("the user's photos as face references", () => {
  it("crops a square about three faces wide around the face", async () => {
    const image = await sharp({ create: { width: 1000, height: 800, channels: 3, background: "#777" } })
      .jpeg()
      .toBuffer();
    const crop = await sharp(await cropAroundFace(image, { left: 0.45, top: 0.2, width: 0.1, height: 0.15 })).metadata();
    // The face is 100 x 120 px, so the square is 3.2 x 120 = 384 px a side.
    expect([crop.width, crop.height]).toEqual([384, 384]);
    expect(await cropAroundFace(image, null)).toBe(image);
    // Too small for Rekognition: the whole picture instead.
    expect(await cropAroundFace(image, { left: 0.5, top: 0.5, width: 0.01, height: 0.01 })).toBe(image);
  });

  it("keeps only photos whose matching face, cropped, still matches the selfie at the pass mark", async () => {
    const [selfie, good, bad, borderline] = await Promise.all([
      portrait(),
      portrait({ hue: "#a86" }),
      portrait({ hue: "#345" }),
      portrait({ hue: "#555" }),
    ]);
    const calls: { source: Buffer; target: Buffer }[] = [];
    setFaceServiceForTests(
      fakeFaces((source, target) => {
        calls.push({ source, target });
        if (target === bad) return 61;
        if (target === borderline) return 97; // above the upload bar (95), under the pass mark (99)
        return 99.4;
      }),
    );
    const refs = await verifiedPhotoReferences(selfie, [good, bad, borderline], { uploadMatchThreshold: 95, likenessThreshold: 99 });
    expect(refs).toHaveLength(1);
    // The kept reference is the crop around the matching face, and it was checked again as the source.
    const crop = refs[0]!;
    expect(crop).not.toBe(good);
    expect(calls).toContainEqual({ source: crop, target: selfie });
    const many = await verifiedPhotoReferences(
      selfie,
      Array.from({ length: 5 }, () => good),
      {
        uploadMatchThreshold: 95,
        likenessThreshold: 99,
      },
    );
    expect(many).toHaveLength(3);
  });

  it("skips a photo whose check fails, but stops for keys AWS refuses", async () => {
    const [selfie, good, flaky] = await Promise.all([portrait(), portrait({ hue: "#a86" }), portrait({ hue: "#345" })]);
    const svc = fakeFaces(() => 99.4);
    svc.compareFaces = async (source, target) => {
      if (target === flaky) throw Object.assign(new Error("slow down"), { name: "ThrottlingException" });
      return { sourceFaceFound: true, faces: [{ box: face, similarity: source === selfie || target === selfie ? 99.4 : 0 }] };
    };
    setFaceServiceForTests(svc);
    const settings = { uploadMatchThreshold: 95, likenessThreshold: 99 };
    expect(await verifiedPhotoReferences(selfie, [good, flaky], settings)).toHaveLength(1);
    svc.compareFaces = async () => {
      throw new RekognitionAccessError(Object.assign(new Error("denied"), { name: "AccessDeniedException" }));
    };
    await expect(verifiedPhotoReferences(selfie, [good], settings)).rejects.toBeInstanceOf(RekognitionAccessError);
  });

  it("checks every Rekognition permission once before paying for pictures, with a blank image", async () => {
    resetFaceCheckAccessForTests();
    const seen: Buffer[] = [];
    const svc = fakeFaces(() => 0);
    svc.recognizeCelebrities = async (image) => {
      seen.push(image);
      throw new RekognitionAccessError(Object.assign(new Error("denied"), { name: "AccessDeniedException" }));
    };
    setFaceServiceForTests(svc);
    await expect(assertFaceChecksAllowed()).rejects.toThrow(/RecognizeCelebrities/);
    const { width, height } = await sharp(seen[0]!).metadata();
    expect([width, height]).toEqual([160, 160]);
    svc.recognizeCelebrities = async () => [];
    await assertFaceChecksAllowed();
    // Confirmed once: later calls don't ask AWS again.
    svc.recognizeCelebrities = async () => {
      throw new Error("should not be called");
    };
    await assertFaceChecksAllowed();
    resetFaceCheckAccessForTests();
  });
});

describe("face match pass mark", () => {
  it("defaults to 99 with real face checks, unless set, and always 90 with the simulated ones", () => {
    expect(defaultPassMark({ LIKENESS_THRESHOLD: undefined, FACE_DRIVER: "rekognition" })).toBe(99);
    expect(defaultPassMark({ LIKENESS_THRESHOLD: 97.5, FACE_DRIVER: "rekognition" })).toBe(97.5);
    expect(defaultPassMark({ LIKENESS_THRESHOLD: undefined, FACE_DRIVER: "mock" })).toBe(90);
    expect(defaultPassMark({ LIKENESS_THRESHOLD: 99.9, FACE_DRIVER: "mock" })).toBe(90);
  });

  it("keeps a typed pass mark between 90 and 99.9, to a tenth", () => {
    expect(clampPassMark(85)).toBe(90);
    expect(clampPassMark(100)).toBe(99.9);
    expect(clampPassMark(99.95)).toBe(99.9);
    expect(clampPassMark(95.25)).toBe(95.3);
    expect(clampPassMark(97)).toBe(97);
  });

  it("treats a blank LIKENESS_THRESHOLD as unset rather than 0", () => {
    setEnv({ LIKENESS_THRESHOLD: "" });
    try {
      expect(readEnv().LIKENESS_THRESHOLD).toBeUndefined();
    } finally {
      setEnv({ LIKENESS_THRESHOLD: undefined });
    }
  });

  it("saves the default on a request when the user hasn't chosen one", async () => {
    const { req } = await newRequest();
    expect(req.likenessThreshold).toBe(90);
  });

  it("ignores a user's own pass mark while face checks are simulated", async () => {
    const { req } = await newRequest({ passMark: 99.5 });
    expect(req.likenessThreshold).toBe(90);
  });

  it("holds back every picture under the user's own pass mark, refunds, and says why", async () => {
    // Real face checks, played by the mock service, whose faces score 91 to 99.5: all under 99.9.
    setEnv({ FACE_DRIVER: "rekognition" });
    setFaceServiceForTests(new MockFaceService());
    let made: Awaited<ReturnType<typeof newRequest>>;
    let before: number | undefined;
    try {
      made = await newRequest({ passMark: 99.97 });
      expect(made.req.likenessThreshold).toBeCloseTo(99.9, 3);
      before = await balance(made.user.id);
      await runRequest(made.req.id);
    } finally {
      setEnv({ FACE_DRIVER: undefined });
    }
    const { user, req } = made;
    const done = await reload(req.id);
    expect(done.status).toBe("failed");
    expect(done.note).toMatch(/None of the versions matched your face closely enough/);
    expect(done.note).toMatch(/pass mark is 99\.9/);
    expect(await balance(user.id)).toBe((before ?? 0) + req.creditsCharged);
    // Every picture, with its score and model, for the admin review panel.
    const review = await candidateReview(req.id);
    expect(review?.passMark).toBeCloseTo(99.9, 3);
    expect(review?.checkedBy).toEqual(["mock"]);
    expect(review?.candidates.length).toBeGreaterThan(0);
    for (const c of review?.candidates ?? []) {
      expect(c.passed).toBe(false);
      expect(c.failReasons).toContain("likeness");
      expect(c.likenessScore).toBeLessThan(99.9);
      expect(c.modelLabel).toBe("Mock model (no API calls)");
      expect(c.delivered).toBe(false);
    }
  });

  it("marks the pictures that were shown in the review", async () => {
    const { req } = await newRequest();
    await runRequest(req.id);
    const shown = await getDb().select().from(results).where(eq(results.requestId, req.id));
    const review = await candidateReview(req.id);
    expect(review?.candidates.filter((c) => c.delivered).length).toBe(shown.length);
    expect(review?.candidates.every((c) => c.imageAvailable)).toBe(true);
    // Each shown picture points at its result, which is how the score line under the photo finds it.
    const ids = new Set(shown.map((r) => r.id));
    for (const c of review?.candidates ?? []) expect(c.delivered ? ids.has(c.resultId!) : c.resultId === null).toBe(true);
  });
});

describe("prompts that keep the person's face", () => {
  const prompt = (args: Partial<Parameters<typeof buildPrompt>[0]> = {}) => {
    const companions: CompanionSettings = { ...alone, count: 2, ages: "20s to 30s", mood: "smiling" };
    const scene = { ...sceneFromPreset(TOKYO, { mode: "reimagine", companions }), tags: [] };
    return buildPrompt({
      kind: "generate",
      mode: "reimagine",
      scene,
      outfit: "keep",
      companions,
      aspect: "4:5",
      resolution: "2K",
      ...args,
    });
  };

  it("keeps the exact face, numbers the photos as one person, and names a real kind of photo", () => {
    const p = prompt({ photos: 3 });
    expect(p).toMatch(/^A candid photo a friend took on a 35mm film camera: a busy Tokyo street at night with neon signs\./);
    // FLUX made three copies of the user when it took each photo for a different person.
    expect(p).toMatch(/Images 1 to 3 are 3 photos of the same real person, the main person, who appears only once in the new photo\./);
    expect(prompt({ photos: 1 })).toMatch(/Image 1 is a photo of a real person, the main person, who appears only once/);
    expect(p).toMatch(/keep their exact face shape and proportions/);
    expect(p).toMatch(/Don't make their face rounder, slimmer, younger, smoother or more symmetrical/);
    // How renders are captioned, not photos.
    expect(p).not.toMatch(/photorealistic|\b2K\b/);
    expect(p).toMatch(/Output: a real photograph, 4:5 aspect ratio$/);
    // Expression and framing are per picture now: nothing fixed here, and no smile is forced.
    expect(p).toMatch(/Person: relaxed and natural, part of the group, wearing/);
    expect(p).not.toMatch(/smile|grin|Framing:/i);
  });

  it("offers six photo styles; Auto is film by day and a flash snapshot at night or indoors", () => {
    expect(resolveStyle("auto", [])).toBe("film");
    expect(resolveStyle("auto", ["night"])).toBe("flash");
    expect(resolveStyle("auto", ["indoor"])).toBe("flash");
    expect(resolveStyle(undefined, ["beach"])).toBe("film");
    const openings: Record<string, RegExp> = {
      phone: /^An ordinary photo a friend took on a modern phone:/,
      film: /^A candid photo a friend took on a 35mm film camera:/,
      flash: /^A candid flash snapshot a friend took on a 35mm point-and-shoot film camera:/,
      pro: /^A photo by a professional photographer on a full-frame camera with a 50mm lens:/,
      bw: /^A black-and-white photo taken on 35mm film:/,
    };
    for (const [style, opening] of Object.entries(openings)) expect(prompt({ style: style as PhotoStyle })).toMatch(opening);
    expect(prompt({ style: "flash" })).toMatch(/Camera: the camera's direct flash is the main light on the people/);
    expect(Object.keys(PHOTO_STYLES)).toEqual(["auto", "phone", "film", "flash", "pro", "bw"]);
    // Film grain comes on with the film looks; the user can still switch it.
    expect(PHOTO_STYLE_KEYS.filter(grainByDefault)).toEqual(["auto", "film", "flash", "bw"]);
  });

  it("lets the user pick the expression, toothy grins and looking away included, or mixes them", () => {
    const group: CompanionSettings = { ...alone, count: 2, mood: "smiling", placement: "beside" };
    expect(expressionFor("big_smile", group, 0)).toMatch(/^a big, natural smile with teeth showing/);
    expect(expressionFor("soft_smile", group, 0)).toMatch(/^a soft, closed-mouth smile/);
    expect(expressionFor("no_smile", group, 0)).toMatch(/without a smile/);
    expect(expressionFor("looking_away", group, 0)).toMatch(/^looking off into the distance, face turned partly away/);
    const mixed = Array.from({ length: 12 }, (_, i) => expressionFor("mix", group, i));
    expect(new Set(mixed).size).toBe(6);
    // The face check needs the face, whatever the expression.
    for (const e of mixed) expect(e).toMatch(/their face clearly visible and in focus$/);
  });

  it("frames close, waist up or full length, or mixes all three", () => {
    expect(framingFor("close", 0)).toMatch(/^a close-up from about the chest up/);
    expect(framingFor("waist", 0)).toMatch(/^a medium shot from about the waist up/);
    expect(framingFor("full", 0)).toMatch(/^a full-length shot from head to toe/);
    expect(new Set(Array.from({ length: 6 }, (_, i) => framingFor("mix", i)))).toEqual(
      new Set([framingFor("close", 0), framingFor("waist", 0), framingFor("full", 0)]),
    );
  });

  it("casts specific, different-looking companions, or uses the user's own description", () => {
    const two: CompanionSettings = { ...alone, count: 2, ages: "20s to 30s", genders: "natural mix", mood: "smiling", placement: "beside" };
    const cast = castFor(two, 0)!;
    expect(cast).toMatch(/^Cast: a woman in her late 20s with .+; a man in his early 30s with .+$/);
    expect(castFor(two, 1)).not.toBe(cast);
    expect(castFor({ ...two, count: 5 }, 0)).toMatch(/; the others look clearly different again$/);
    expect(castFor({ ...two, genders: "mostly men" }, 0)).toMatch(/^Cast: a man .+; a man /);
    expect(castFor(alone, 0)).toBeNull();
    const described = { ...two, description: "my sister with long red hair, and a tall friend with a beard." };
    expect(castFor(described, 0)).toBeNull();
    expect(prompt({ companions: described })).toMatch(
      /Companions: 2 adults: my sister with long red hair, and a tall friend with a beard, smiling, natural candid poses/,
    );
  });

  it("gives each picture its own candid moment, without props a scene may lack or a set gaze", () => {
    const group: CompanionSettings = { ...alone, count: 2, mood: "smiling", placement: "beside" };
    const moments = Array.from({ length: 6 }, (_, i) => momentFor(group, i));
    const solo = Array.from({ length: 6 }, (_, i) => momentFor(alone, i));
    expect(new Set(moments).size).toBe(6);
    expect(new Set(solo).size).toBe(6);
    expect(momentFor(group, 6)).toBe(moments[0]);
    for (const m of [...moments, ...solo]) {
      // The Expression line sets face and gaze; streets, benches and walls aren't in every scene.
      expect(m).not.toMatch(/camera|smil|grin|look|street|bench|wall|walking|mid-stride/);
      // Leaning needs something to lean on, and a scene without it gets a person leaning on air.
      expect(m).not.toMatch(/something nearby|\blean(s|ing)? (on|against)\b|\b(resting|sitting|perched|propped)\b/);
    }
    expect(moments.some((m) => m?.includes("the companions"))).toBe(true);
  });

  it("fits the moment to the companions: one, in the background, or busy with an activity", () => {
    const one = Array.from({ length: 6 }, (_, i) => momentFor({ ...alone, count: 1, mood: "relaxed", placement: "beside" }, i));
    for (const m of one) expect(m).not.toMatch(/companions/);
    expect(one.some((m) => m?.includes("the companion"))).toBe(true);
    const back = momentFor({ ...alone, count: 3, mood: "smiling", placement: "background" }, 0);
    expect(back).toBe(momentFor(alone, 0));
    for (const mood of ["toasting", "walking", "playing volleyball"])
      expect(momentFor({ ...alone, count: 2, mood, placement: "beside" }, 0)).toBeNull();
  });

  it("adds each picture's lines to new pictures only; a scene Claude wrote keeps the user's own words first", () => {
    const companions: CompanionSettings = { ...alone, count: 2, mood: "smiling", placement: "beside" };
    const req = {
      kind: "generate",
      mode: "reimagine",
      aspect: "4:5",
      resolution: "2K",
      companions,
      framing: "mix",
      expression: "mix",
    } as Parameters<typeof generateRequestFor>[0];
    const signal = new AbortController().signal;
    const scene = (source: "preset" | "mock" | "llm") => ({ ...sceneFromPreset(TOKYO, req), tags: [], source });
    const prompt = (r: typeof req, p: object) => generateRequestFor(r, { refs: [], prompt: "P", ...p } as never, 1, signal, 2).prompt;
    const lines = (source: "preset" | "llm") => pictureLines({ companions, scene: { source }, framing: "mix", expression: "mix" }, 2);
    expect(prompt(req, { scene: scene("preset") })).toBe(["P", ...lines("preset")].join("\n"));
    expect(lines("preset").map((l) => l.split(":")[0])).toEqual(["Framing", "Moment", "Cast", "Expression"]);
    expect(prompt(req, { scene: scene("mock") })).toBe(["P", ...lines("preset")].join("\n"));
    // The user's words win: no moment, and framing and expression only "unless the scene says otherwise".
    const llm = lines("llm");
    expect(prompt(req, { scene: scene("llm") })).toBe(["P", ...llm].join("\n"));
    expect(llm.find((l) => l.startsWith("Moment:"))).toBeUndefined();
    expect(llm.find((l) => l.startsWith("Expression:"))).toMatch(/^Expression: unless the scene says otherwise, /);
    const exact = { cutout: Buffer.alloc(1), rect: {}, canvas: {}, base: Buffer.alloc(1), mask: Buffer.alloc(1) };
    expect(prompt({ ...req, mode: "exact" }, { scene: scene("preset"), exact })).toBe("P");
    expect(prompt({ ...req, kind: "refine" }, { scene: scene("preset"), refineBase: Buffer.alloc(1) })).toBe("P");
    // The same rule decides the lines saved for the admin panel.
    expect(picturePromptLines(req, { scene: scene("preset") } as never, 2)).toEqual(lines("preset"));
    expect(picturePromptLines(req, { scene: scene("preset"), exact } as never, 2)).toBeNull();
    expect(picturePromptLines({ ...req, kind: "refine" }, { scene: scene("preset"), refineBase: Buffer.alloc(1) } as never, 2)).toBeNull();
  });
});

describe("comparing models (COMPARE_MODELS)", () => {
  it("splits an admin's pictures between the models in turn, and leaves everyone else on one model", async () => {
    mkdirSync(rootPath(".data"), { recursive: true });
    writeFileSync(rootPath(".data/test-catalog.json"), JSON.stringify([{ ...getModel("mock"), key: "mock-b", label: "Second mock" }]));
    setEnv({ MODEL_CATALOG_FILE: ".data/test-catalog.json", COMPARE_MODELS: "mock, mock-b" });
    resetCatalogForTests();
    try {
      const admin = await newRequest();
      await getDb().update(users).set({ role: "admin" }).where(eq(users.id, admin.user.id));
      await runRequest(admin.req.id);
      const review = await candidateReview(admin.req.id);
      const first = review!.candidates.filter((c) => c.batch === 1);
      expect(first.map((c) => c.model)).toEqual(["mock", "mock-b", "mock", "mock-b", "mock", "mock-b"]);
      expect(first.find((c) => c.model === "mock-b")?.modelLabel).toBe("Second mock");
      // Each picture's moment is saved, and the two models share each one so they compare fairly.
      const { companions, framing, expression } = await reload(admin.req.id);
      const m = (i: number) => pictureLines({ companions, scene: { source: "preset" }, framing, expression }, i).join("\n");
      expect(first.map((c) => c.moment)).toEqual([m(0), m(0), m(1), m(1), m(2), m(2)]);
      expect(m(0)).toMatch(/^Framing: /);

      const other = await newRequest();
      await runRequest(other.req.id);
      const plain = await candidateReview(other.req.id);
      expect(new Set(plain!.candidates.map((c) => c.model))).toEqual(new Set(["mock"]));
    } finally {
      setEnv({ MODEL_CATALOG_FILE: undefined, COMPARE_MODELS: undefined });
      resetCatalogForTests();
    }
  });

  it("tells admins on the Generate step which models a request compares and how many pictures each makes", () => {
    expect(comparePlan(6, { COMPARE_MODELS: "" })).toBeNull();
    expect(comparePlan(6, { COMPARE_MODELS: "nano-banana-2.1@fal, flux-2-pro@fal, flux-3-image@fal" })).toEqual([
      { key: "nano-banana-2.1@fal", label: "Nano Banana 2.1 (fal)", pictures: 2 },
      { key: "flux-2-pro@fal", label: "FLUX.2 [pro] (fal)", pictures: 2 },
      { key: "flux-3-image@fal", label: "FLUX 3 Image (fal)", pictures: 2 },
    ]);
    // Pictures take turns, so the first models get the extra ones; an unknown key shows as itself.
    const uneven = comparePlan(6, { COMPARE_MODELS: "mock,flux-9@fal,flux-2-pro@fal,flux-3-image@fal" })!;
    expect(uneven.map((m) => [m.label, m.pictures])).toEqual([
      [modelLabel("mock"), 2],
      ["flux-9@fal", 2],
      ["FLUX.2 [pro] (fal)", 1],
      ["FLUX 3 Image (fal)", 1],
    ]);
  });

  it("names a compared model the app doesn't know, or one missing its key, before deploying", () => {
    const e = { ...readEnv(), COMPARE_MODELS: "nano-banana-2.1@fal, flux-9@fal", FAL_KEY: undefined };
    const problems = modelSetupProblems(e).join("\n");
    expect(problems).toMatch(/COMPARE_MODELS has flux-9@fal, which isn't a model the app knows/);
    expect(problems).toMatch(/COMPARE_MODELS has nano-banana-2.1@fal, which needs FAL_KEY/);
    expect(modelSetupProblems({ ...e, COMPARE_MODELS: "flux-2-pro@fal", FAL_KEY: "k" })).toEqual([]);
  });
});

describe("Content Credentials and the visible mark", () => {
  it("leaves Content Credentials out of new pictures and marked copies when switched off", async () => {
    setEnv({ CONTENT_CREDENTIALS: "off" });
    try {
      const { user, req } = await newRequest();
      await runRequest(req.id);
      const [r] = await getDb().select().from(results).where(eq(results.requestId, req.id));
      expect(r!.c2paManifestId).toBeNull();
      expect((await readLabel(await getStorage().get(r!.imageKey), "image/jpeg")).present).toBe(false);
      expect((await readLabel(await getStorage().get(r!.previewKey!), "image/jpeg")).present).toBe(false);
      await downloadResult(user.id, r!.id, { mark: true });
      const [after] = await getDb().select().from(results).where(eq(results.id, r!.id));
      expect(after!.markedKey).toBe(keys.resultMarked(user.id, r!.id, false));
      expect((await readLabel(await getStorage().get(after!.markedKey!), "image/jpeg")).present).toBe(false);
    } finally {
      setEnv({ CONTENT_CREDENTIALS: undefined });
    }
  });

  it("re-makes a marked copy cached from the old mark, and deletes the old file", async () => {
    const { user, req } = await newRequest();
    await runRequest(req.id);
    const [r] = await getDb().select().from(results).where(eq(results.requestId, req.id));
    const oldKey = `users/${user.id}/results/${r!.id}/marked.jpg`;
    await getStorage().put(oldKey, Buffer.from("old"), "image/jpeg");
    await getDb().update(results).set({ markedKey: oldKey }).where(eq(results.id, r!.id));
    await downloadResult(user.id, r!.id, { mark: true });
    const [after] = await getDb().select().from(results).where(eq(results.id, r!.id));
    expect(after!.markedKey).toBe(keys.resultMarked(user.id, r!.id));
    expect(await getStorage().exists(oldKey)).toBe(false);
    expect((await readLabel(await getStorage().get(after!.markedKey!), "image/jpeg")).present).toBe(true);
  });

  it("draws the mark as shapes in the bottom-right corner (no fonts needed)", async () => {
    const { svg } = visibleMarkSvg(40);
    expect(svg).not.toMatch(/<text/);
    expect(svg).toMatch(/<polyline/);
    const plain = await sharp({ create: { width: 1000, height: 1250, channels: 3, background: "#808080" } })
      .jpeg()
      .toBuffer();
    const marked = await addVisibleMark(plain);
    const { data, info } = await sharp(marked).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([1000, 1250]);
    const at = (x: number, y: number) => data[(y * info.width + x) * info.channels]!;
    let bright = 0;
    let dark = 0;
    for (let y = 1150; y < 1240; y++) {
      for (let x = 870; x < 990; x++) {
        if (at(x, y) > 220) bright++;
        if (at(x, y) < 90) dark++;
      }
    }
    expect(bright).toBeGreaterThan(50); // the white letters
    expect(dark).toBeGreaterThan(500); // the dark badge
    expect(Math.abs(at(100, 100) - 128)).toBeLessThan(6); // the rest is untouched
  });
});

describe("Amazon Rekognition errors", () => {
  it("explains keys AWS refuses, and still treats a picture without a face as no face", async () => {
    const image = await portrait();
    const svc = new RekognitionFaceService();
    const send = vi.spyOn(RekognitionClient.prototype, "send");
    send.mockRejectedValue(Object.assign(new Error("not authorized"), { name: "AccessDeniedException" }) as never);
    await expect(svc.detectFaces(image)).rejects.toBeInstanceOf(RekognitionAccessError);
    await expect(svc.compareFaces(image, image)).rejects.toThrow(/AWS_ACCESS_KEY_ID/);
    send.mockRejectedValue(
      Object.assign(new Error("Request has invalid parameters: no face in target"), { name: "InvalidParameterException" }) as never,
    );
    expect(await svc.compareFaces(image, image)).toEqual({ sourceFaceFound: true, faces: [] });
  });
});

describe("production settings for face checks", () => {
  const asVercel = (vars: Record<string, string | undefined>): Env => {
    const names = ["VERCEL", ...Object.keys(vars), "DATABASE_URL"];
    const saved = Object.fromEntries(names.map((k) => [k, process.env[k]]));
    setEnv({ VERCEL: "1", ...vars });
    try {
      return readEnv();
    } finally {
      setEnv(saved);
    }
  };
  const privateTest = {
    PRIVATE_TEST_MODE: "true",
    ADMIN_EMAILS: "owner@example.org",
    C2PA_DEV_CERTS: "true",
    PRIMARY_MODEL: "nano-banana-2.1@fal",
    FAL_KEY: "fal-test",
    BETTER_AUTH_SECRET: "x".repeat(40),
    DATABASE_URL: "postgres://postgres.abc:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres",
    STORAGE_DRIVER: "supabase",
    SUPABASE_URL: "https://abc.supabase.co",
    SUPABASE_SECRET_KEY: "sb_secret_x",
    EMAIL_DRIVER: "resend",
    RESEND_API_KEY: "re_x",
    EMAIL_FROM: "onboarding@resend.dev",
    CRON_SECRET: "c".repeat(32),
  };
  const text = (e: Env) => productionProblems(e).join("\n");

  it("asks for AWS keys when Rekognition runs on Vercel", () => {
    const noKeys = { AWS_ACCESS_KEY_ID: undefined, AWS_SECRET_ACCESS_KEY: undefined };
    expect(text(asVercel({ ...privateTest, ...noKeys, FACE_DRIVER: "rekognition" }))).toMatch(
      /AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY are required/,
    );
    const ready = asVercel({ ...privateTest, FACE_DRIVER: "rekognition", AWS_ACCESS_KEY_ID: "AKIATEST", AWS_SECRET_ACCESS_KEY: "s" });
    expect(productionProblems(ready)).toEqual([]);
  });

  it("needs no signing certificate with Content Credentials off", () => {
    const { C2PA_DEV_CERTS: _, ...withoutCerts } = privateTest;
    expect(text(asVercel(withoutCerts))).toMatch(/C2PA_CERT_PEM/);
    expect(productionProblems(asVercel({ ...withoutCerts, CONTENT_CREDENTIALS: "off" }))).toEqual([]);
    // Outside private test mode the consent text and terms promise AI labels.
    expect(text(asVercel({ ...privateTest, PRIVATE_TEST_MODE: "false", CONTENT_CREDENTIALS: "off" }))).toMatch(
      /CONTENT_CREDENTIALS=off is only for private test mode/,
    );
  });

  it("rejects a pass mark outside 0 to 100", () => {
    expect(text(asVercel({ ...privateTest, LIKENESS_THRESHOLD: "150" }))).toMatch(/LIKENESS_THRESHOLD is a face match pass mark/);
    expect(productionProblems(asVercel({ ...privateTest, LIKENESS_THRESHOLD: "99.5" }))).toEqual([]);
  });
});

describe("photo options and the order pictures are shown in", () => {
  it("ranks by face match and realism together", () => {
    const base = { passMark: 99, prominent: true, minorIssues: 0 };
    const closestButStock = rankScore({ ...base, likeness: 99.99, realism: 3 });
    const realButFurther = rankScore({ ...base, likeness: 99.6, realism: 9 });
    expect(realButFurther).toBeGreaterThan(closestButStock);
    expect(rankScore({ ...base, likeness: 99.99, realism: 9 })).toBeGreaterThan(realButFurther);
    // Face match counts from the pass mark up; below it, nothing.
    expect(rankScore({ ...base, likeness: 98, realism: 9 })).toBeCloseTo(0.45 * 0.9 + 0.1);
  });

  it("finishes a picture with film grain or black and white, the same way each time", async () => {
    const img = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 200, g: 120, b: 60 } } })
      .png()
      .toBuffer();
    expect(await finishPhoto(img, { grain: false, mono: false })).toBe(img);
    const a = await finishPhoto(img, { grain: true, mono: false, seed: 3 });
    expect(a.equals(await finishPhoto(img, { grain: true, mono: false, seed: 3 }))).toBe(true);
    const { data } = await sharp(a).raw().toBuffer({ resolveWithObject: true });
    const reds = Array.from({ length: data.length / 3 }, (_, i) => data[i * 3]!);
    // Grain varies a flat color by a few levels, around film's slightly softer tone (200 becomes about 196).
    expect(new Set(reds).size).toBeGreaterThan(3);
    for (const r of reds) expect(Math.abs(r - 196)).toBeLessThanOrEqual(10);
    const mono = await sharp(await finishPhoto(img, { grain: true, mono: true, seed: 3 }))
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(mono.info.channels).toBe(3);
    for (let i = 0; i < mono.data.length; i += 3) {
      expect(mono.data[i]).toBe(mono.data[i + 1]);
      expect(mono.data[i]).toBe(mono.data[i + 2]);
    }
  });

  it("stores the options with film grain on for the film looks, and checks the companions' description", async () => {
    const u = await verifiedUser();
    const { upload } = await processUpload(u.id, await portrait());
    const base = { uploadIds: [upload.id], presetId: "tropical-beach", mode: "reimagine" as const };
    const pro = await createRequest(u.id, { ...base, style: "pro", framing: "full", expression: "big_smile" }, { enqueue: false });
    expect([pro.style, pro.framing, pro.expression, pro.grain]).toEqual(["pro", "full", "big_smile", false]);
    const flash = await createRequest(u.id, { ...base, style: "flash" }, { enqueue: false });
    expect([flash.framing, flash.expression, flash.grain]).toEqual(["mix", "mix", true]);
    await expect(
      createRequest(u.id, { ...base, companions: { count: 2, description: "Taylor Swift and a friend" } }, { enqueue: false }),
    ).rejects.toThrow(/real or famous/);
  });

  it("makes black-and-white pictures for that style, film grain and the user's description included", async () => {
    const u = await verifiedUser();
    const { upload } = await processUpload(u.id, await portrait());
    await runCutout(upload.id);
    const req = await createRequest(
      u.id,
      {
        uploadIds: [upload.id],
        presetId: "tropical-beach",
        mode: "reimagine",
        style: "bw",
        companions: { count: 1, description: "a friend with a red cap" },
      },
      { enqueue: false },
    );
    await runRequest(req.id);
    const [shown] = await getDb().select().from(results).where(eq(results.requestId, req.id));
    const { data } = await sharp(await getStorage().get(shown!.imageKey))
      .raw()
      .toBuffer({ resolveWithObject: true });
    let spread = 0;
    for (let i = 0; i < data.length; i += 3)
      spread = Math.max(spread, Math.abs(data[i]! - data[i + 1]!), Math.abs(data[i]! - data[i + 2]!));
    expect(spread).toBeLessThanOrEqual(3);
    const row = await reload(req.id);
    expect(row.grain).toBe(true);
    expect(row.prompt).toMatch(/^A black-and-white photo taken on 35mm film:/);
    expect(row.prompt).toMatch(/Companions: 1 adult: a friend with a red cap/);
    const [first] = await getDb().select().from(candidates).where(eq(candidates.requestId, req.id)).limit(1);
    expect(first!.moment).toMatch(/^Framing: .+\nMoment: .+\nExpression: .+$/);
  });
});
