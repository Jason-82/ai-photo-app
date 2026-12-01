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
      return "the same clothes as in the first reference photo";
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
      "The reference photos all show the same real person. Make a new photo of them that is unmistakably that person: keep their exact face shape and proportions, eyes, eyebrows, nose, mouth, ears, hairline and hair, skin tone, skin texture and body shape.",
      "Don't make their face rounder, slimmer, younger, smoother or more symmetrical than in the reference images.",
      `Scene: ${a.scene.sceneDescription}`,
      `Time and light: ${a.scene.timeOfDay}, ${a.scene.lighting}`,
      `Camera: ${a.scene.cameraStyle}, natural photo, no filters`,
      // A face that fills more of the frame keeps the person's likeness (and scores higher on the face check).
      "Framing: unless the scene says otherwise, a medium shot from about the waist up, so the person's face is large, sharp and well lit",
      `Person: ${a.scene.pose}, wearing ${outfitText(a.outfit, a.scene.tags)}`,
      `Companions: ${companionText(a.companions)}`,
      `Composition: the person from the reference photos is the clear subject, ${placementText(a.companions, a.scene)}`,
      // Generators default to a polished, retouched look that reads as fake.
      "Realism: like an unedited photo from a good phone or camera: real skin texture with pores and fine lines, natural light and shadows, slight grain in low light, no retouching, airbrushing or beauty filter",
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

/**
 * A soft, closed-mouth smile. A blank stare looks stiff (tying the expression to the reference photos gave
 * one), and a wide grin changes the face (and fails the face check). Said positively, without naming the
 * grin: one model drew a grin after "no wide, toothy grin".
 */
const SMILE = "a soft, closed-mouth smile";
const OWN_EXPRESSION = `with ${SMILE}`;

export function defaultPose(mode: RequestMode, companions: CompanionSettings): string {
  if (mode === "exact") return "as in the photo";
  if (companions.count > 0) return `relaxed and natural, part of the group, ${OWN_EXPRESSION}`;
  return `a relaxed, natural pose, ${OWN_EXPRESSION}`;
}

/**
 * Candid moments, one per picture, so a request's pictures don't all share one stiff pose. Every one keeps
 * the face toward the camera with at most a soft smile (laughs, glances and turned heads cost likeness),
 * and none names a prop a scene may lack (a street, a bench, a wall).
 */
const groupMoments = (them: string, oneOfThem: string) => [
  `turning toward the camera in the middle of a conversation with ${them}`,
  `an arm around ${oneOfThem}, both facing the camera`,
  `standing close together with ${them}, relaxed`,
  `leaning in together with ${them} for a friend's photo`,
  `${them === "the companion" ? "the companion chats" : "the companions chat"} beside them while they look at the camera`,
  `pausing with ${them} and turning to the camera`,
];
const SOLO_MOMENTS = [
  "relaxed, hands in pockets",
  "arms loosely crossed, at ease",
  "pausing and turning to the camera",
  "standing at a slight angle, head turned toward the camera",
  "hands loosely clasped in front, at ease",
  "one hand adjusting a sleeve or collar, casual",
];
/** Companion moods that are already an activity: the Companions line sets the moment. */
const ACTIVITY_MOODS = new Set(["toasting", "walking", "playing volleyball"]);

/**
 * The moment for the picture at this index, or null when the companions' activity already sets it.
 * Companions in the background get solo moments, so the scene keeps them back there.
 */
export function momentFor(companions: CompanionSettings, index: number): string | null {
  if (companions.count > 0 && ACTIVITY_MOODS.has(companions.mood)) return null;
  const group = companions.count > 0 && companions.placement !== "background";
  const moments = group
    ? companions.count === 1
      ? groupMoments("the companion", "the companion")
      : groupMoments("the companions", "one of the companions")
    : SOLO_MOMENTS;
  return `Moment: ${moments[index % moments.length]}; the main person's face toward the camera, clearly visible and in focus, with ${SMILE}`;
}
