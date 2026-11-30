import type { CelebrityHit, CompareResult, DetectedFace, FaceMatch, ModerationLabel } from "../checks/types";
import type { FaceBox, JudgeVerdict, SceneTag } from "../db/schema";
import { iou } from "../images/process";
import { SWIMWEAR_TAGS } from "./presets";

export type PolicyOptions = {
  tags: SceneTag[];
  minConfidence: number;
  allowSwimwear: boolean;
  allowKissing: boolean;
};

function swimContext(tags: SceneTag[]): boolean {
  return tags.some((t) => SWIMWEAR_TAGS.includes(t));
}

/**
 * Maps image-moderation labels (Rekognition's taxonomy, matched by name so a
 * taxonomy revision degrades gracefully) to the spec's content rules.
 * Returns the reasons an image fails; empty means it passes.
 *
 * Notes on the taxonomy:
 * - "Swimwear or Underwear" lumps both together, so swimwear is allowed only
 *   in beach/pool/boat scenes and lingerie is caught by the LLM judge.
 * - Alcohol is allowed (the "toasting" mood), drugs are not.
 */
export function evaluateModeration(labels: ModerationLabel[], opts: PolicyOptions): string[] {
  const reasons = new Set<string>();
  for (const l of labels) {
    if (l.confidence < opts.minConfidence) continue;
    const name = `${l.name} ${l.parent ?? ""} ${l.topLevel ?? ""}`.toLowerCase();
    const own = l.name.toLowerCase();
    if (/kiss/.test(own)) {
      if (!opts.allowKissing) reasons.add("unsafe:kissing");
      continue;
    }
    if (
      /explicit|sexual|sex toy|nudity|nude|intimate|genital|exposed|implied/.test(own) ||
      (/explicit/.test(name) && !/non-explicit/.test(own))
    ) {
      reasons.add("unsafe:nudity");
      continue;
    }
    if (/swimwear|underwear|revealing/.test(name)) {
      if (!(opts.allowSwimwear && swimContext(opts.tags))) reasons.add("unsafe:swimwear_outside_beach");
      continue;
    }
    if (/weapon|violence|graphic|gore|blood|corpse|emaciat|death|crash|explosion|blast|self.?harm|hanging|disturbing/.test(name)) {
      reasons.add("unsafe:violence");
      continue;
    }
    if (/hate|nazi|supremac|extremis/.test(name)) {
      reasons.add("unsafe:hate");
      continue;
    }
    if (/drug|pill|paraphernalia/.test(name)) {
      reasons.add("unsafe:drugs");
    }
    // Alcohol, tobacco, gambling and rude gestures are not banned by the spec.
  }
  return [...reasons];
}

/** Safety booleans from the vision-LLM judge. */
export function evaluateJudgeSafety(judge: JudgeVerdict | undefined, opts: PolicyOptions): string[] {
  if (!judge) return [];
  const s = judge.safety ?? {};
  const out: string[] = [];
  if (judge.refused) out.push("unsafe:judge_refused");
  if (s.nudity_or_sexual) out.push("unsafe:nudity");
  if (s.lingerie_or_underwear) out.push("unsafe:lingerie");
  if (s.swimwear && !(opts.allowSwimwear && swimContext(opts.tags))) out.push("unsafe:swimwear_outside_beach");
  if (s.apparent_minor) out.push("unsafe:minor");
  if (s.weapon_or_violence) out.push("unsafe:violence");
  if (s.hate_symbol) out.push("unsafe:hate");
  if (s.drug_use) out.push("unsafe:drugs");
  if (s.official_document_or_evidence) out.push("unsafe:official_or_evidence");
  if (s.kissing_or_romantic_intimacy && !opts.allowKissing) out.push("unsafe:kissing");
  return out;
}

/** Faces that read as children by estimated age range. */
export function minorFaces(faces: DetectedFace[], opts: { highBelow: number; lowBelow: number }): DetectedFace[] {
  return faces.filter(
    (f) => (f.ageHigh !== undefined && f.ageHigh < opts.highBelow) || (f.ageLow !== undefined && f.ageLow < opts.lowBelow),
  );
}

/** Celebrity matches on any face other than the user's own (a user may resemble someone famous). */
export function celebrityOnOtherFaces(hits: CelebrityHit[], userFace: FaceBox | undefined, minConfidence: number): CelebrityHit[] {
  return hits.filter((h) => h.confidence >= minConfidence && !(userFace && iou(h.box, userFace) > 0.3));
}

/**
 * Likeness and the clone check: the best face must match the user, and no
 * other face may match them too (models often paste the user's face onto
 * companions).
 */
/**
 * One picture compared with several references of the user: each face in the picture keeps its
 * best similarity to any reference (the Face Check Spec's "several references, best score"). Every
 * comparison sees the same picture, so its faces are matched across comparisons by position.
 * Never averaged: a reference that misses an angle can't drag a good match down.
 */
export function bestOfComparisons(results: CompareResult[]): FaceMatch[] {
  const merged: FaceMatch[] = [];
  for (const r of results) {
    if (!r.sourceFaceFound) continue;
    for (const f of r.faces) {
      const same = merged.find((m) => iou(m.box, f.box) >= 0.5);
      if (same) same.similarity = Math.max(same.similarity, f.similarity);
      else merged.push({ box: f.box, similarity: f.similarity });
    }
  }
  return merged.sort((a, b) => b.similarity - a.similarity);
}

export function evaluateLikeness(faces: FaceMatch[], opts: { likenessThreshold: number; cloneThreshold: number }) {
  const [best, ...others] = faces;
  const cloneMax = others.reduce((m, f) => Math.max(m, f.similarity), 0);
  const reasons: string[] = [];
  if (!best) reasons.push("no_face");
  else if (best.similarity < opts.likenessThreshold) reasons.push("likeness");
  if (cloneMax >= opts.cloneThreshold) reasons.push("clone");
  return { likeness: best?.similarity ?? 0, userFace: best?.box, cloneMax, reasons };
}
