import type { CompanionSettings, RequestMode, SceneSpec, SceneTag } from "../db/schema";
import type { Aspect, Resolution } from "../images/process";
import { SWIMWEAR_TAGS } from "./presets";
import { stripGenericLookWords } from "./rules";

export const OUTFITS = {
  keep: "Keep mine",
  beach_casual: "Beach casual",
  smart_casual: "Smart casual",
  formal: "Formal",
} as const;
export type Outfit = keyof typeof OUTFITS;

export const COMPANION_AGES = ["20s", "30s", "40s", "50s", "60s and up", "20s to 30s", "30s to 50s", "mixed ages"] as const;
export const COMPANION_GENDERS = ["natural mix", "mostly women", "mostly men", "even mix"] as const;
export const COMPANION_BACKGROUNDS = ["natural mix", "varied backgrounds"] as const;
export const COMPANION_MOODS = ["smiling", "laughing", "talking", "toasting", "walking", "playing volleyball", "relaxed"] as const;
export const COMPANION_PLACEMENTS = { beside: "Beside me", around: "Around me", background: "In the background" } as const;
export const MAX_COMPANIONS = 6;

function outfitText(outfit: Outfit, tags: SceneTag[]): string {
  const swim = tags.some((t) => SWIMWEAR_TAGS.includes(t));
  switch (outfit) {
    case "keep":
      return "the same clothes as in the reference photos";
    case "beach_casual":
      return swim
        ? "beach casual clothes such as a linen shirt, shorts or a sundress (ordinary swimwear is fine)"
        : "light, casual summer clothes";
    case "smart_casual":
      return "smart casual clothes";
    case "formal":
      return "formal evening wear";
  }
}

function companionText(c: CompanionSettings): string {
  if (c.count <= 0) {
    return "none. No other people in the foreground; any distant passers-by are small, out of focus and not looking at the camera";
  }
  const people = c.count === 1 ? "1 adult" : `${c.count} adults`;
  const genders = c.genders === "natural mix" ? "a natural mix of genders" : c.genders;
  const backgrounds = c.backgrounds === "natural mix" ? "a natural mix of backgrounds" : c.backgrounds;
  return [
    people,
    `in their ${c.ages}`.replace("in their mixed ages", "of mixed adult ages"),
    genders,
    backgrounds,
    c.mood,
    "natural candid poses, varied ages and features, different heights and builds, real skin texture and imperfect hair",
    "not resembling any real or famous person, and not resembling the main person",
  ].join(", ");
}

function placementText(c: CompanionSettings, scene: SceneSpec): string {
  if (c.count <= 0) return scene.placement || "framed naturally";
  const where =
    c.placement === "beside"
      ? "with the companions beside them"
      : c.placement === "around"
        ? "with the companions gathered around them"
        : "with the companions in the background, smaller and farther away";
  return `${scene.placement ? `${scene.placement}, ` : ""}${where}, and the main person has the largest and sharpest face in the frame`;
}

export type PromptArgs = {
  mode: RequestMode;
  scene: SceneSpec;
  outfit: Outfit;
  companions: CompanionSettings;
  aspect: Aspect;
  resolution: Resolution;
};

/** The spec's starting prompt template, for Reimagine. */
export function reimaginePrompt(a: PromptArgs): string {
  return stripGenericLookWords(
    [
      "Edit the reference photo. The person must be unmistakably the same real person as in the reference images: keep their exact face shape and proportions, eyes, eyebrows, nose, mouth, ears, hairline and hair, skin tone, skin texture and body shape.",
      "Don't make their face rounder, slimmer, younger, smoother or more symmetrical than in the reference images.",
      `Scene: ${a.scene.sceneDescription}`,
      `Time and light: ${a.scene.timeOfDay}, ${a.scene.lighting}`,
      `Camera: ${a.scene.cameraStyle}, natural photo, no filters`,
      // A face that fills more of the frame keeps the person's likeness (and scores higher on the face check).
      "Framing: unless the scene says otherwise, a medium shot from about the waist up, so the person's face is large, sharp and well lit",
      `Person: ${a.scene.pose}, wearing ${outfitText(a.outfit, a.scene.tags)}`,
      `Companions: ${companionText(a.companions)}`,
      `Composition: the person from the reference photos is the clear subject, ${placementText(a.companions, a.scene)}`,
      `Output: photorealistic, ${a.aspect} aspect ratio, ${a.resolution}`,
    ].join("\n"),
  );
}

/** Keep me exact, pass 1: generate the world around a fixed cutout. */
export function exactBackgroundPrompt(a: PromptArgs): string {
  return stripGenericLookWords(
    [
      "The person in this image is already in place and must stay exactly as they are: do not change, move, redraw, recolor, crop or cover any part of them.",
      `Replace the plain background with: ${a.scene.sceneDescription}`,
      `Time and light: ${a.scene.timeOfDay}, ${a.scene.lighting}`,
      `Camera: ${a.scene.cameraStyle}, natural photo, no filters; match the perspective, scale and horizon to the person`,
      `Companions: ${companionText(a.companions)}; place them so they never overlap or cover the person`,
      `Composition: the existing person stays the clear subject${a.companions.count > 0 ? `, ${placementText(a.companions, a.scene)}` : ""}`,
      `Output: photorealistic, ${a.aspect} aspect ratio, ${a.resolution}`,
    ].join("\n"),
  );
}

/** Keep me exact, pass 2: match light, shadows and color without touching the face. */
export function harmonizePrompt(scene: SceneSpec): string {
  return [
    `Adjust only the lighting, shadows and color grading so the main person matches the scene (${scene.timeOfDay}, ${scene.lighting}).`,
    "Add natural contact shadows where they meet the ground or furniture.",
    "Do not change anyone's face, expression, body, pose or clothing, and do not change the background or the composition.",
    "Output: the same photo, photorealistic.",
  ].join("\n");
}

/** Step 7: edit a chosen result. The original references always come along to stop drift compounding. */
export function refinePrompt(a: PromptArgs & { refineText: string }): string {
  return stripGenericLookWords(
    [
      `Edit the first image: ${a.refineText.trim().replace(/\s+/g, " ")}.`,
      "Keep everything else the same.",
      "The main person must still look exactly like the person in the other reference images: same face, hair, skin tone, body shape and identity.",
      a.companions.count > 0
        ? "Companions stay adults who don't resemble any real or famous person or the main person."
        : "Don't add other people in the foreground.",
      `Output: photorealistic, ${a.aspect} aspect ratio, ${a.resolution}`,
    ].join("\n"),
  );
}

export function buildPrompt(a: PromptArgs & { refineText?: string | null; kind: "generate" | "refine" }): string {
  if (a.kind === "refine" && a.refineText) return refinePrompt({ ...a, refineText: a.refineText });
  return a.mode === "exact" ? exactBackgroundPrompt(a) : reimaginePrompt(a);
}

/** The same kind of expression as the user's photos: a wide grin that isn't theirs changes the face (and fails the face check). */
const OWN_EXPRESSION = "with the same kind of expression as in the reference photos (no wide, toothy grin unless they show one)";

export function defaultPose(mode: RequestMode, companions: CompanionSettings): string {
  if (mode === "exact") return "as in the photo";
  if (companions.count > 0) return `${companions.mood === "walking" ? "walking" : "standing"} naturally and relaxed, ${OWN_EXPRESSION}`;
  return `a relaxed, natural pose, looking toward the camera, ${OWN_EXPRESSION}`;
}
