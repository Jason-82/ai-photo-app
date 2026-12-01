import type { CompanionSettings, RequestMode, SceneSpec, SceneTag } from "../db/schema";
import type { Aspect, Resolution } from "../images/process";
import type { Expression, Framing, PhotoStyle } from "./photo-options";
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
  const described = c.description?.trim();
  if (described) {
    return [
      `${people}: ${described.replace(/[.\s]+$/, "")}`,
      c.mood,
      "natural candid poses, real skin texture and imperfect hair",
      "not resembling any real or famous person, and not resembling the main person",
    ].join(", ");
  }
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
  /** How many of the user's photos go with the prompt (they are images 1 to n). */
  photos?: number;
  style?: PhotoStyle;
};

/**
 * Each photo style names a real kind of photo: an opening line (models weigh the start most) and its
 * camera and light. Without one, models fall back to a polished stock-photo look.
 */
const STYLES: Record<Exclude<PhotoStyle, "auto">, { opening: string; camera: string }> = {
  phone: {
    opening: "An ordinary photo a friend took on a modern phone",
    camera: "the phone's everyday look: ordinary sharpness, a bright sky or window may blow out, a little noise in the shadows",
  },
  film: {
    opening: "A candid photo a friend took on a 35mm film camera",
    camera: "35mm color negative film: natural fine grain, soft contrast, highlights that roll off gently, warm skin tones",
  },
  flash: {
    opening: "A candid flash snapshot a friend took on a 35mm point-and-shoot film camera",
    camera:
      "the camera's direct flash is the main light on the people: bright, slightly harsh frontal light, small highlights on foreheads and noses, a hard shadow edge just behind them; the background darker and warmer, fine film grain, a little glow around bright lights",
  },
  pro: {
    opening: "A photo by a professional photographer on a full-frame camera with a 50mm lens",
    camera: "natural light, shallow depth of field with a softly blurred background, crisp focus on the eyes, true-to-life color",
  },
  bw: {
    opening: "A black-and-white photo taken on 35mm film",
    camera: "black-and-white film: rich contrast, deep blacks, bright highlights, visible natural grain",
  },
};

/** Auto: a flash snapshot at night or indoors, film otherwise (the looks people most read as real). */
export function resolveStyle(style: PhotoStyle | undefined, tags: SceneTag[]): Exclude<PhotoStyle, "auto"> {
  if (style && style !== "auto") return style;
  return tags.includes("night") || tags.includes("indoor") ? "flash" : "film";
}

/** Numbered so multi-reference models (FLUX) treat every photo as the same person, not one person each. */
function samePerson(photos: number): string {
  return photos > 1
    ? `Images 1 to ${photos} are ${photos} photos of the same real person, the main person, who appears only once in the new photo.`
    : "Image 1 is a photo of a real person, the main person, who appears only once in the new photo.";
}

const REALISM =
  "Realism: a real, unretouched photo of a real moment: natural skin with its real texture and lines, real light and shadows, clothes with natural creases, a lived-in place";

/** The spec's starting prompt template, for Reimagine. */
export function reimaginePrompt(a: PromptArgs): string {
  const style = STYLES[resolveStyle(a.style, a.scene.tags)];
  return stripGenericLookWords(
    [
      `${style.opening}: ${a.scene.sceneDescription.replace(/[.\s]+$/, "")}.`,
      `${samePerson(a.photos ?? 1)} Make a new photo of them that is unmistakably that person: keep their exact face shape and proportions, eyes, eyebrows, nose, mouth, ears, hairline and hair, skin tone, skin texture and body shape.`,
      "Don't make their face rounder, slimmer, younger, smoother or more symmetrical than in their photos.",
      `Time and light: ${a.scene.timeOfDay}, ${a.scene.lighting}`,
      `Camera: ${style.camera}`,
      `Person: ${a.scene.pose}, wearing ${outfitText(a.outfit, a.scene.tags)}`,
      `Companions: ${companionText(a.companions)}`,
      `Composition: the main person is the clear subject, ${placementText(a.companions, a.scene)}`,
      // Generators default to a polished, retouched look that reads as fake.
      REALISM,
      // "Photorealistic" and "2K" are how renders are captioned, not photos; the API sets the size.
      `Output: a real photograph, ${a.aspect} aspect ratio`,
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
      `Camera: ${STYLES[resolveStyle(a.style, a.scene.tags)].camera}; match the perspective, scale and horizon to the person`,
      `Companions: ${companionText(a.companions)}; place them so they never overlap or cover the person`,
      `Composition: the existing person stays the clear subject${a.companions.count > 0 ? `, ${placementText(a.companions, a.scene)}` : ""}`,
      `Output: a real photograph, ${a.aspect} aspect ratio`,
    ].join("\n"),
  );
}

/** Keep me exact, pass 2: match light, shadows and color without touching the face. */
export function harmonizePrompt(scene: SceneSpec): string {
  return [
    `Adjust only the lighting, shadows and color grading so the main person matches the scene (${scene.timeOfDay}, ${scene.lighting}).`,
    "Add natural contact shadows where they meet the ground or furniture.",
    "Do not change anyone's face, expression, body, pose or clothing, and do not change the background or the composition.",
    "Output: the same photo.",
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
      `Output: a real photograph, ${a.aspect} aspect ratio`,
    ].join("\n"),
  );
}

export function buildPrompt(a: PromptArgs & { refineText?: string | null; kind: "generate" | "refine" }): string {
  if (a.kind === "refine" && a.refineText) return refinePrompt({ ...a, refineText: a.refineText });
  return a.mode === "exact" ? exactBackgroundPrompt(a) : reimaginePrompt(a);
}

/** The pose line. Expression, gaze and framing are separate, per-picture lines (see pictureLines). */
export function defaultPose(mode: RequestMode, companions: CompanionSettings): string {
  if (mode === "exact") return "as in the photo";
  if (companions.count > 0) return "relaxed and natural, part of the group";
  return "a relaxed, natural pose";
}

/**
 * Candid moments, one per picture, so a request's pictures don't all share one stiff pose. They set the
 * body and the companions only (the Expression line sets face and gaze), and none names a prop a scene may
 * lack (a street, a bench, a wall).
 */
const groupMoments = (them: string, oneOfThem: string) => [
  `in the middle of a conversation with ${them}`,
  `an arm around ${oneOfThem}`,
  `standing close together with ${them}, relaxed`,
  `squeezed in close with ${them} for a photo, shoulders touching`,
  `${them} amused by something the main person just said`,
  `pausing for a moment with ${them}`,
];
const SOLO_MOMENTS = [
  "relaxed, hands in pockets",
  "arms loosely crossed, at ease",
  "pausing for a moment",
  "standing at a slight angle",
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
  return `Moment: ${moments[index % moments.length]}`;
}

const EXPRESSION_LINES: Record<Exclude<Expression, "mix">, string> = {
  big_smile: "a big, natural smile with teeth showing, looking at the camera",
  soft_smile: "a soft, closed-mouth smile, looking at the camera",
  no_smile: "a relaxed, natural expression without a smile, looking into the lens",
  looking_away: "looking off into the distance, face turned partly away in a three-quarter view",
};
/** "Mix it up": a different expression and gaze for each picture of the request. */
const mixedExpressions = (group: boolean) => [
  EXPRESSION_LINES.soft_smile,
  EXPRESSION_LINES.big_smile,
  group ? "laughing with the companions, eyes crinkled, face toward the camera" : "laughing, eyes crinkled, face toward the camera",
  EXPRESSION_LINES.no_smile,
  group ? "smiling at one of the companions, face in a three-quarter view" : EXPRESSION_LINES.looking_away,
  "a slight smile, looking just past the camera",
];

/** The face is always asked to stay visible and sharp: the face check needs it, whatever the expression. */
export function expressionFor(expression: Expression, companions: CompanionSettings, index: number): string {
  const group = companions.count > 0 && companions.placement !== "background";
  // Shifted every 6 pictures, so a mix of 12 doesn't pair each moment with the same expression twice.
  const mixed = mixedExpressions(group);
  const line = expression === "mix" ? mixed[(index + Math.floor(index / mixed.length)) % mixed.length]! : EXPRESSION_LINES[expression];
  return `${line}; their face clearly visible and in focus`;
}

const FRAMING_LINES: Record<Exclude<Framing, "mix">, string> = {
  close: "a close-up from about the chest up, the main person's face large and sharp",
  waist: "a medium shot from about the waist up, the main person's face large, sharp and well lit",
  full: "a full-length shot from head to toe, the main person still the clear subject with a sharp face",
};
const MIXED_FRAMINGS = ["waist", "close", "full"] as const;

export function framingFor(framing: Framing, index: number): string {
  if (framing !== "mix") return FRAMING_LINES[framing];
  return FRAMING_LINES[MIXED_FRAMINGS[(index + Math.floor(index / MIXED_FRAMINGS.length)) % MIXED_FRAMINGS.length]!];
}

/**
 * Specific, different-looking companions, picked per picture when the user didn't describe them: "a natural
 * mix" reads as a casting brief (and stock photos), and distinct features keep the user's face off them.
 */
const WOMEN = [
  "with long curly auburn hair and freckles",
  "with a short black bob",
  "with straight dark hair in a low ponytail",
  "with wavy blonde shoulder-length hair",
  "with braids pulled back and small hoop earrings",
  "with a short pixie cut",
];
const MEN = [
  "with a full blond beard and a knit beanie",
  "with curly dark hair and stubble",
  "with a shaved head and a trimmed beard",
  "with shaggy brown hair",
  "with short red hair and a broad build",
  "with long dark hair tied back",
];
const AGE_PHRASES: Record<string, string[]> = {
  "20s": ["20s"],
  "30s": ["30s"],
  "40s": ["40s"],
  "50s": ["50s"],
  "60s and up": ["60s", "70s"],
  "20s to 30s": ["late 20s", "early 30s", "mid 20s", "mid 30s"],
  "30s to 50s": ["30s", "40s", "early 50s"],
  "mixed ages": ["20s", "40s", "60s", "30s", "50s"],
};
const GENDER_ORDER: Record<string, ("w" | "m")[]> = {
  "mostly women": ["w", "w", "m"],
  "mostly men": ["m", "m", "w"],
};

export function castFor(companions: CompanionSettings, index: number): string | null {
  if (companions.count <= 0 || companions.description?.trim()) return null;
  const ages = AGE_PHRASES[companions.ages] ?? [companions.ages];
  const order = GENDER_ORDER[companions.genders] ?? ["w", "m"];
  const named = Math.min(companions.count, 3);
  const people = Array.from({ length: named }, (_, i) => {
    const k = index + i;
    const woman = order[k % order.length] === "w";
    const look = (woman ? WOMEN : MEN)[(index * 2 + i) % 6]!;
    return `${woman ? "a woman" : "a man"} in ${woman ? "her" : "his"} ${ages[k % ages.length]} ${look}`;
  });
  return `Cast: ${people.join("; ")}${companions.count > named ? "; the others look clearly different again" : ""}`;
}

/**
 * The lines added to one picture's prompt: its framing, candid moment, companions and expression. With
 * "mix", each picture gets a different one; a scene Claude wrote from the user's words keeps its own pose,
 * and its framing and expression yield to what the user wrote.
 */
export function pictureLines(
  a: { companions: CompanionSettings; scene: Pick<SceneSpec, "source">; framing: Framing; expression: Expression },
  index: number,
): string[] {
  const userWords = a.scene.source === "llm";
  const unless = userWords ? "unless the scene says otherwise, " : "";
  const moment = userWords ? null : momentFor(a.companions, index);
  const cast = castFor(a.companions, index);
  return [
    `Framing: ${unless}${framingFor(a.framing, index)}`,
    ...(moment ? [moment] : []),
    ...(cast ? [cast] : []),
    `Expression: ${unless}${expressionFor(a.expression, a.companions, index)}`,
  ];
}
