/**
 * The photo options a user picks on the create screen. Labels and hints only (no imports), so the
 * pages can show them; the words each one adds to the prompt live in prompt-template.ts.
 */

export const PHOTO_STYLES = {
  auto: { label: "Auto", hint: "Film by day, a flash snapshot at night" },
  phone: { label: "Phone photo", hint: "An everyday photo from a phone" },
  film: { label: "Film", hint: "35mm film: soft color, natural grain" },
  flash: { label: "Flash snapshot", hint: "A point-and-shoot with the flash on, like a night out" },
  pro: { label: "Pro camera", hint: "A photographer's camera: crisp, background softly blurred" },
  bw: { label: "Black & white", hint: "Black-and-white film" },
} as const;
export type PhotoStyle = keyof typeof PHOTO_STYLES;
export const PHOTO_STYLE_KEYS = Object.keys(PHOTO_STYLES) as [PhotoStyle, ...PhotoStyle[]];

export const FRAMINGS = {
  mix: { label: "Mix", hint: "Some close, some waist up, some full body" },
  close: { label: "Close-up", hint: "From the chest up" },
  waist: { label: "Waist up", hint: "From the waist up" },
  full: { label: "Full body", hint: "Head to toe" },
} as const;
export type Framing = keyof typeof FRAMINGS;
export const FRAMING_KEYS = Object.keys(FRAMINGS) as [Framing, ...Framing[]];

export const EXPRESSIONS = {
  mix: { label: "Mix it up", hint: "A different expression in each picture" },
  big_smile: { label: "Big smile", hint: "A big smile, teeth and all" },
  soft_smile: { label: "Soft smile", hint: "A soft, closed-mouth smile" },
  no_smile: { label: "No smile", hint: "Relaxed and natural, not smiling" },
  looking_away: { label: "Looking away", hint: "Looking off into the distance" },
} as const;
export type Expression = keyof typeof EXPRESSIONS;
export const EXPRESSION_KEYS = Object.keys(EXPRESSIONS) as [Expression, ...Expression[]];

/** Film grain suits the styles that imitate film; the user can still switch it either way. */
export function grainByDefault(style: PhotoStyle): boolean {
  return style === "auto" || style === "film" || style === "flash" || style === "bw";
}

/** The longest companion description a user can type. */
export const MAX_COMPANION_DESCRIPTION = 300;
