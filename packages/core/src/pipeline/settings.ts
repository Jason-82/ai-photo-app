import { type Env, env } from "../env";

/** The face match pass marks users may choose in Settings (Rekognition similarity). */
export const PASS_MARK_MIN = 90;
export const PASS_MARK_MAX = 99.9;

/**
 * The pass mark for users who haven't chosen one: LIKENESS_THRESHOLD, else 99 (the same person
 * scores 99 or more; useful marks sit in the high 90s). With the simulated face check it's always
 * 90: its scores are made up (91 to 99.5, and 98.7 for any real photo).
 */
export function defaultPassMark(e: Pick<Env, "LIKENESS_THRESHOLD" | "FACE_DRIVER"> = env()): number {
  if (e.FACE_DRIVER === "mock") return 90;
  return e.LIKENESS_THRESHOLD ?? 99;
}

/** A pass mark someone typed, rounded to a tenth and kept between PASS_MARK_MIN and PASS_MARK_MAX. */
export function clampPassMark(n: number): number {
  return Math.min(PASS_MARK_MAX, Math.max(PASS_MARK_MIN, Math.round(n * 10) / 10));
}

/**
 * The pass mark a new request uses: the user's own, else the default. With simulated face checks
 * (FACE_DRIVER=mock) the scores are made up (every real photo gets 98.7), so a pass mark chosen
 * for real scores would only hold everything back: the default applies until real checks are on.
 */
export function passMarkFor(user: { likenessThreshold: number | null }): number {
  if (user.likenessThreshold === null || env().FACE_DRIVER === "mock") return defaultPassMark();
  return clampPassMark(user.likenessThreshold);
}

/** Pipeline knobs in one place. All are starting values to tune in the bake-off. */
export function pipelineSettings() {
  const e = env();
  return {
    candidatesPerBatch: e.CANDIDATES_PER_BATCH,
    resultsPerRequest: e.RESULTS_PER_REQUEST,
    maxBatches: e.MAX_BATCHES,
    uploadMatchThreshold: e.UPLOAD_MATCH_THRESHOLD,
    likenessThreshold: defaultPassMark(e),
    cloneThreshold: e.CLONE_THRESHOLD,
    celebrityMinConfidence: e.CELEBRITY_MIN_CONFIDENCE,
    qualityMinOverall: e.QUALITY_MIN_OVERALL,
    moderationMinConfidence: e.MODERATION_MIN_CONFIDENCE,
    minorAgeHighBelow: e.MINOR_AGE_HIGH_BELOW,
    minorAgeLowBelow: e.MINOR_AGE_LOW_BELOW,
    personCountToleranceLargeGroups: e.PERSON_COUNT_TOLERANCE_LARGE_GROUPS,
    batchDeadlineMs: e.BATCH_DEADLINE_MS,
    harmonize: e.HARMONIZE,
    allowSwimwear: e.ALLOW_SWIMWEAR,
    allowKissing: e.ALLOW_KISSING,
  };
}

export type PipelineSettings = ReturnType<typeof pipelineSettings>;

/** Rekognition list prices per image (first pricing tier). Liveness is per check. */
export const REKOGNITION_PRICE = { image: 0.001, liveness: 0.015 } as const;
