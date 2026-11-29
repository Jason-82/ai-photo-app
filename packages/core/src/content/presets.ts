import type { SceneTag } from "../db/schema";

export type PresetSeed = {
  id: string;
  name: string;
  description: string;
  scene: string;
  timeOfDay: string;
  lighting: string;
  cameraStyle: string;
  tags: SceneTag[];
  /** Two CSS colors for the preset card until real sample photos exist. */
  gradient: [string, string];
};

/**
 * The 12 starting presets from the spec. Wording avoids "beautiful" and
 * "perfect", which push faces toward a generic AI look.
 */
export const PRESET_SEEDS: PresetSeed[] = [
  {
    id: "tropical-beach",
    name: "Tropical beach",
    description: "Turquoise water, white sand, palm shade",
    scene: "a tropical beach with turquoise water, fine white sand and a few leaning palm trees",
    timeOfDay: "late morning",
    lighting: "bright natural sunlight with soft shadows",
    cameraStyle: "35mm travel photo",
    tags: ["beach", "water", "nature"],
    gradient: ["#2bc4c4", "#f4e3b5"],
  },
  {
    id: "mountain-summit",
    name: "Mountain summit",
    description: "Rocky peak above the clouds",
    scene: "a rocky mountain summit above a sea of clouds, distant peaks on the horizon",
    timeOfDay: "early morning",
    lighting: "crisp clear sunlight, cool air haze",
    cameraStyle: "wide-angle outdoor photo",
    tags: ["mountain", "nature"],
    gradient: ["#6b8cae", "#e8eef5"],
  },
  {
    id: "alpine-lake",
    name: "Alpine lake",
    description: "Glassy lake, pine forest, snowy peaks",
    scene: "the shore of a still alpine lake with pine forest and snow-capped peaks reflected in the water",
    timeOfDay: "mid afternoon",
    lighting: "soft daylight with gentle reflections",
    cameraStyle: "35mm landscape-style portrait",
    tags: ["mountain", "water", "nature"],
    gradient: ["#3a7d6e", "#bcd9e6"],
  },
  {
    id: "paris-cafe",
    name: "Paris café",
    description: "Sidewalk table on a Paris street",
    scene: "a sidewalk table at a classic Paris café with wicker chairs and a quiet street behind",
    timeOfDay: "late afternoon",
    lighting: "warm natural light, open shade",
    cameraStyle: "50mm street photo",
    tags: ["city"],
    gradient: ["#8a5a44", "#f1d6b8"],
  },
  {
    id: "santorini-terrace",
    name: "Santorini terrace",
    description: "White walls, blue domes, Aegean view",
    scene: "a whitewashed terrace in Santorini with blue domes and a view over the Aegean Sea",
    timeOfDay: "golden hour",
    lighting: "warm low sun, long soft shadows",
    cameraStyle: "35mm travel photo",
    tags: ["city", "water"],
    gradient: ["#2f5fa7", "#f7f3ea"],
  },
  {
    id: "nyc-rooftop-night",
    name: "New York rooftop at night",
    description: "City lights from a rooftop bar",
    scene: "a rooftop terrace in New York City at night with the lit skyline behind",
    timeOfDay: "night",
    lighting: "city glow and warm string lights, slight bokeh",
    cameraStyle: "low-light 35mm photo",
    tags: ["city", "night"],
    gradient: ["#1b1f3a", "#e0a458"],
  },
  {
    id: "tokyo-street-night",
    name: "Tokyo street at night",
    description: "Neon signs on a narrow street",
    scene: "a narrow Tokyo side street at night lined with neon signs and small restaurants",
    timeOfDay: "night",
    lighting: "colorful neon and shop light, wet pavement reflections",
    cameraStyle: "low-light street photo",
    tags: ["city", "night"],
    gradient: ["#2a0f4a", "#ff4f8b"],
  },
  {
    id: "desert-sunset",
    name: "Desert at sunset",
    description: "Dunes glowing at sundown",
    scene: "rolling sand dunes in a wide desert",
    timeOfDay: "sunset",
    lighting: "warm orange backlight, long shadows",
    cameraStyle: "telephoto outdoor portrait",
    tags: ["desert", "nature"],
    gradient: ["#e0703a", "#f6c98a"],
  },
  {
    id: "ski-lodge",
    name: "Ski lodge",
    description: "Cozy lodge with snowy slopes outside",
    scene: "a wooden ski lodge with a stone fireplace and snowy slopes visible through large windows",
    timeOfDay: "afternoon",
    lighting: "warm interior light mixed with cool window light",
    cameraStyle: "35mm indoor photo",
    tags: ["snow", "mountain", "indoor"],
    gradient: ["#7a4b2a", "#e9eef2"],
  },
  {
    id: "yacht-deck",
    name: "Yacht deck",
    description: "Teak deck on open blue water",
    scene: "the teak deck of a sailing yacht on open blue water with a coastline in the distance",
    timeOfDay: "midday",
    lighting: "bright sun with sparkling water reflections",
    cameraStyle: "35mm travel photo",
    tags: ["boat", "water"],
    gradient: ["#0f5c8c", "#d8eef7"],
  },
  {
    id: "safari",
    name: "Safari",
    description: "Savanna with acacia trees and wildlife",
    scene: "an open savanna with acacia trees and a few giraffes and zebras at a safe distance",
    timeOfDay: "golden hour",
    lighting: "warm low sun, dusty air",
    cameraStyle: "telephoto travel photo",
    tags: ["nature"],
    gradient: ["#9c6b2f", "#f0d9a0"],
  },
  {
    id: "northern-lights",
    name: "Northern lights",
    description: "Aurora over a snowy landscape",
    scene: "a snowy open landscape under green and violet northern lights in a starry sky",
    timeOfDay: "night",
    lighting: "aurora glow with a soft fill light on the person's face",
    cameraStyle: "long-exposure night photo, the person sharp",
    tags: ["snow", "night", "nature"],
    gradient: ["#0b2a3a", "#4ef0a8"],
  },
];

/** Scene tags where ordinary swimwear is allowed (see the spec's Open decisions). */
export const SWIMWEAR_TAGS: SceneTag[] = ["beach", "pool", "boat"];

export const ALL_SCENE_TAGS: SceneTag[] = [
  "beach",
  "pool",
  "water",
  "snow",
  "mountain",
  "city",
  "night",
  "indoor",
  "nature",
  "desert",
  "boat",
];
