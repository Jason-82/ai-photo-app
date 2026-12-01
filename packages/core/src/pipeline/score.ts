import { getFaceService } from "../checks";
import type { DetectedFace, FaceMatch } from "../checks/types";
import {
  bestOfComparisons,
  celebrityOnOtherFaces,
  evaluateJudgeSafety,
  evaluateLikeness,
  evaluateModeration,
  minorFaces,
} from "../content/policy";
import type { CandidateSafety, CompanionSettings, JudgeVerdict, SceneTag } from "../db/schema";
import { forAnalysis } from "../images/process";
import { getLlm } from "../llm";
import { type CallContext, tracked } from "../telemetry";
import { type PipelineSettings, REKOGNITION_PRICE } from "./settings";

export type ScoreInput = {
  image: Buffer;
  selfie: Buffer;
  /** The user's own photos, already checked against the selfie: likeness is the best match against any reference. */
  references?: Buffer[];
  sceneDescription: string;
  tags: SceneTag[];
  companions: CompanionSettings;
  settings: PipelineSettings;
  /** Skip the LLM judge (used for the post-harmonization safety re-check). */
  skipJudge?: boolean;
};

export type ScoreResult = {
  passed: boolean;
  reasons: string[];
  likeness: number;
  cloneMax: number;
  quality: number;
  judge?: JudgeVerdict;
  safety: CandidateSafety;
  faceCount: number;
  rank: number;
};

const SEVERE_ISSUES = new Set(["extra_limbs", "warped_face", "duplicate_person"]);

function area(f: { box: { width: number; height: number } }): number {
  return f.box.width * f.box.height;
}

/**
 * How the pictures that pass are ordered (the best 4 are shown): face match and realism count equally.
 * Face match is measured from the pass mark up, since every passing picture scores close to 100 (at a
 * pass mark of 99, 99.95 counts 0.95 and 99.5 counts 0.5); realism is the judge's 0 to 10. Being the clear
 * subject and minor flaws adjust it a little.
 */
export function rankScore(a: { likeness: number; passMark: number; realism?: number; prominent: boolean; minorIssues: number }): number {
  const room = Math.max(0.1, 100 - a.passMark);
  const likeNorm = Math.max(0, Math.min(1, (a.likeness - a.passMark) / room));
  const realismNorm = Math.max(0, Math.min(1, (a.realism ?? 7) / 10));
  return 0.45 * likeNorm + 0.45 * realismNorm + 0.1 * (a.prominent ? 1 : 0) - 0.03 * a.minorIssues;
}

/** Pure decision logic, separated so it can be unit-tested without services. */
export function decide(args: {
  cmpFaces: FaceMatch[];
  faces: DetectedFace[];
  labels: Parameters<typeof evaluateModeration>[0];
  celebrities: Parameters<typeof celebrityOnOtherFaces>[0];
  judge?: JudgeVerdict;
  tags: SceneTag[];
  companions: CompanionSettings;
  settings: PipelineSettings;
}): Omit<ScoreResult, "judge"> {
  const s = args.settings;
  const policy = {
    tags: args.tags,
    minConfidence: s.moderationMinConfidence,
    allowSwimwear: s.allowSwimwear,
    allowKissing: s.allowKissing,
  };
  const like = evaluateLikeness(args.cmpFaces, { likenessThreshold: s.likenessThreshold, cloneThreshold: s.cloneThreshold });
  const reasons = [...like.reasons];

  const celebs = celebrityOnOtherFaces(args.celebrities, like.userFace, s.celebrityMinConfidence);
  if (celebs.length) reasons.push("celebrity");
  const minors = minorFaces(args.faces, { highBelow: s.minorAgeHighBelow, lowBelow: s.minorAgeLowBelow });
  if (minors.length) reasons.push("unsafe:minor");
  reasons.push(...evaluateModeration(args.labels, policy));
  reasons.push(...evaluateJudgeSafety(args.judge, policy));

  const judge = args.judge;
  if (judge) {
    if (judge.overall < s.qualityMinOverall) reasons.push("quality");
    for (const issue of judge.issues) if (SEVERE_ISSUES.has(issue)) reasons.push(`quality:${issue}`);
    const expected = 1 + args.companions.count;
    const tolerance = args.companions.count >= 4 ? s.personCountToleranceLargeGroups : 0;
    if (Math.abs(judge.personCount - expected) > tolerance) reasons.push("person_count");
  }

  // Soft signal: the user should have the largest face (spec: Making them look real).
  const userArea = like.userFace ? like.userFace.width * like.userFace.height : 0;
  const biggestOther = args.cmpFaces.slice(1).reduce((m, f) => Math.max(m, area(f)), 0);
  const prominent = userArea > 0 && userArea >= biggestOther * 0.9 && (judge?.subjectProminent ?? true);
  const minorIssues = (judge?.issues ?? []).filter((i) => !SEVERE_ISSUES.has(i)).length;
  const rank = rankScore({
    likeness: like.likeness,
    passMark: s.likenessThreshold,
    realism: judge?.realism,
    prominent,
    minorIssues,
  });

  const unique = [...new Set(reasons)];
  return {
    passed: unique.length === 0,
    reasons: unique,
    likeness: like.likeness,
    cloneMax: like.cloneMax,
    quality: judge?.overall ?? 0,
    safety: {
      moderation: args.labels.map((l) => ({ name: l.name, parent: l.parent, confidence: Math.round(l.confidence) })),
      celebrities: celebs.map((c) => ({ name: c.name, confidence: Math.round(c.confidence) })),
      minors: minors.length,
      judgeFlags: Object.entries(judge?.safety ?? {})
        .filter(([, v]) => v)
        .map(([k]) => k),
    },
    faceCount: args.faces.length,
    rank,
  };
}

/** Spec step 5: likeness, quality and safety, run in parallel on one candidate. */
export async function scoreCandidate(input: ScoreInput, ctx?: CallContext): Promise<ScoreResult> {
  const face = getFaceService();
  const analysis = await forAnalysis(input.image);
  const price = () => (face.provider === "mock" ? 0 : REKOGNITION_PRICE.image);
  const t = <T>(operation: "compare_faces" | "detect_faces" | "moderation" | "celebrity", fn: () => Promise<T>) =>
    tracked(ctx, { provider: face.provider, model: operation.replace("_", "-"), operation }, fn, price);

  // Each reference is the source (its one face) and the picture the target (every face in it).
  const sources = [input.selfie, ...(input.references ?? [])];
  const [cmps, faces, labels, celebrities, judge] = await Promise.all([
    Promise.all(sources.map((source) => t("compare_faces", () => face.compareFaces(source, analysis)))),
    t("detect_faces", () => face.detectFaces(analysis)),
    t("moderation", () => face.moderate(analysis)),
    t("celebrity", () => face.recognizeCelebrities(analysis)),
    input.skipJudge
      ? Promise.resolve(undefined)
      : getLlm().judge(
          {
            image: analysis,
            sceneDescription: input.sceneDescription,
            expectedPeople: 1 + input.companions.count,
            companionPlacement: input.companions.placement,
          },
          ctx,
        ),
  ]);
  const result = decide({
    cmpFaces: bestOfComparisons(cmps),
    faces,
    labels,
    celebrities,
    judge,
    tags: input.tags,
    companions: input.companions,
    settings: input.settings,
  });
  return { ...result, judge };
}
