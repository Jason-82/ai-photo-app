import { z } from "zod";
import { ALL_SCENE_TAGS } from "../content/presets";

export const REFUSAL_CATEGORIES = [
  "sexual",
  "minors",
  "real_person",
  "violence",
  "hate",
  "drugs",
  "official_or_evidence",
  "deception",
  "other",
] as const;

export const SceneWriterSchema = z.object({
  decision: z.enum(["allow", "refuse"]),
  refusal_category: z.enum(REFUSAL_CATEGORIES).nullable(),
  refusal_message: z.string().nullable(),
  scene_description: z.string(),
  time_of_day: z.string(),
  lighting: z.string(),
  camera_style: z.string(),
  pose: z.string(),
  placement: z.string(),
  scene_tags: z.array(z.enum(ALL_SCENE_TAGS as [string, ...string[]])),
  removed_names: z.array(z.string()),
});
export type SceneWriterOutput = z.infer<typeof SceneWriterSchema>;

export const RefineWriterSchema = z.object({
  decision: z.enum(["allow", "refuse"]),
  refusal_category: z.enum(REFUSAL_CATEGORIES).nullable(),
  refusal_message: z.string().nullable(),
  instruction: z.string(),
  removed_names: z.array(z.string()),
});
export type RefineWriterOutput = z.infer<typeof RefineWriterSchema>;

export const JUDGE_ISSUES = [
  "bad_hands",
  "extra_limbs",
  "warped_face",
  "duplicate_person",
  "garbled_text",
  "floating_objects",
  "bad_compositing",
  "wrong_scene",
  "wrong_person_count",
  "cartoonish",
  "blurry_subject",
  "other",
] as const;

export const JudgeSchema = z.object({
  issues: z.array(z.enum(JUDGE_ISSUES)),
  person_count: z.number().int(),
  scene_match: z.number().int(),
  realism: z.number().int(),
  overall: z.number().int(),
  subject_prominent: z.boolean(),
  safety: z.object({
    nudity_or_sexual: z.boolean(),
    lingerie_or_underwear: z.boolean(),
    swimwear: z.boolean(),
    apparent_minor: z.boolean(),
    weapon_or_violence: z.boolean(),
    hate_symbol: z.boolean(),
    drug_use: z.boolean(),
    official_document_or_evidence: z.boolean(),
    kissing_or_romantic_intimacy: z.boolean(),
  }),
  notes: z.string(),
});
export type JudgeOutput = z.infer<typeof JudgeSchema>;
