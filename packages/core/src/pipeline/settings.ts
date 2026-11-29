import { env } from "../env";

/** Pipeline knobs in one place. All are starting values to tune in the bake-off. */
export function pipelineSettings() {
  const e = env();
  return {
    candidatesPerBatch: e.CANDIDATES_PER_BATCH,
    resultsPerRequest: e.RESULTS_PER_REQUEST,
    maxBatches: e.MAX_BATCHES,
    uploadMatchThreshold: e.UPLOAD_MATCH_THRESHOLD,
    likenessThreshold: e.LIKENESS_THRESHOLD,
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
