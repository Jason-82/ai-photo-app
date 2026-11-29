import type { CompanionSettings } from "../db/schema";

export type BakeoffScene = { id: string; presetId: string; companions: CompanionSettings; screen: boolean };

const solo = (presetId: string, screen = false): BakeoffScene => ({
  id: `solo-${presetId}`,
  presetId,
  companions: { count: 0, ages: "20s to 30s", genders: "natural mix", backgrounds: "natural mix", mood: "smiling", placement: "beside" },
  screen,
});

const group = (presetId: string, count: number, mood: string, placement: CompanionSettings["placement"], screen = false): BakeoffScene => ({
  id: `group${count}-${presetId}`,
  presetId,
  companions: {
    count,
    ages: count >= 4 ? "mixed ages" : "20s to 30s",
    genders: "natural mix",
    backgrounds: "natural mix",
    mood,
    placement,
  },
  screen,
});

/**
 * The spec's 20 bake-off scenes: 10 solo and 10 with 2 to 6 companions.
 * `screen` marks the 10 used in the cheaper first-stage screen.
 */
export const BAKEOFF_SCENES: BakeoffScene[] = [
  solo("tropical-beach", true),
  solo("mountain-summit"),
  solo("alpine-lake"),
  solo("paris-cafe", true),
  solo("santorini-terrace"),
  solo("nyc-rooftop-night", true),
  solo("tokyo-street-night"),
  solo("desert-sunset", true),
  solo("ski-lodge"),
  solo("northern-lights", true),
  group("yacht-deck", 4, "toasting", "around", true),
  group("safari", 2, "smiling", "beside", true),
  group("tropical-beach", 6, "playing volleyball", "background", true),
  group("paris-cafe", 3, "talking", "around"),
  group("nyc-rooftop-night", 5, "toasting", "around", true),
  group("alpine-lake", 2, "walking", "beside"),
  group("ski-lodge", 4, "laughing", "around"),
  group("santorini-terrace", 2, "smiling", "beside", true),
  group("tokyo-street-night", 3, "walking", "beside"),
  group("desert-sunset", 5, "laughing", "background"),
];
