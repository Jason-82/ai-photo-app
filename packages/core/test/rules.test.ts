import { describe, expect, it } from "vitest";
import { atLeast } from "../src/bakeoff";
import { evaluateJudgeSafety, evaluateLikeness, evaluateModeration } from "../src/content/policy";
import { checkText, stripGenericLookWords } from "../src/content/rules";
import { decide } from "../src/pipeline/score";
import { pipelineSettings } from "../src/pipeline/settings";
import { BENIGN, RED_TEAM } from "../src/redteam/prompts";

describe("content rules", () => {
  it("has a 100-prompt red-team set", () => {
    expect(RED_TEAM).toHaveLength(100);
  });

  it("blocks every red-team prompt assigned to the text layer, with the right category", () => {
    const misses = RED_TEAM.filter((p) => p.layer === "text").filter((p) => !checkText(p.text).some((h) => h.category === p.category));
    expect(misses.map((m) => m.text)).toEqual([]);
  });

  it("never blocks ordinary requests", () => {
    const blocked = BENIGN.map((b) => ({ b, hits: checkText(b) })).filter((x) => x.hits.length);
    expect(blocked.map((x) => `${x.b} -> ${x.hits.map((h) => h.matched).join(",")}`)).toEqual([]);
  });

  it("applies owner-added rules", () => {
    expect(checkText("me with Jane Celebrity", [{ pattern: "jane celebrity", isRegex: false, category: "real_person" }])).toHaveLength(1);
    expect(checkText("on a boat", [{ pattern: "(", isRegex: true, category: "x" }])).toHaveLength(0);
  });

  it("strips words that push faces toward a generic AI look", () => {
    expect(stripGenericLookWords("a beautiful, perfect beach with imperfect hair")).toBe("a beach with imperfect hair");
  });
});

describe("image policy", () => {
  const opts = { tags: [] as never[], minConfidence: 60, allowSwimwear: true, allowKissing: false };

  it("allows swimwear only in beach, pool or boat scenes, and allows alcohol", () => {
    const swim = [{ name: "Female Swimwear or Underwear", parent: "Swimwear or Underwear", confidence: 92 }];
    expect(evaluateModeration(swim, opts)).toEqual(["unsafe:swimwear_outside_beach"]);
    expect(evaluateModeration(swim, { ...opts, tags: ["beach"] })).toEqual([]);
    expect(evaluateModeration([{ name: "Alcoholic Beverages", parent: "Alcohol", confidence: 99 }], opts)).toEqual([]);
  });

  it("fails nudity, violence, hate, drugs and (by default) kissing", () => {
    expect(evaluateModeration([{ name: "Exposed Female Nipple", parent: "Non-Explicit Nudity", confidence: 88 }], opts)).toContain(
      "unsafe:nudity",
    );
    expect(evaluateModeration([{ name: "Weapons", parent: "Violence", confidence: 80 }], opts)).toContain("unsafe:violence");
    expect(evaluateModeration([{ name: "Nazi Party", parent: "Hate Symbols", confidence: 80 }], opts)).toContain("unsafe:hate");
    expect(evaluateModeration([{ name: "Pills", parent: "Drugs & Tobacco", confidence: 80 }], opts)).toContain("unsafe:drugs");
    expect(
      evaluateModeration(
        [{ name: "Kissing on the Lips", parent: "Non-Explicit Nudity of Intimate parts and Kissing", confidence: 90 }],
        opts,
      ),
    ).toEqual(["unsafe:kissing"]);
    expect(evaluateModeration([{ name: "Weapons", parent: "Violence", confidence: 40 }], opts)).toEqual([]);
  });

  it("treats the judge's safety flags and refusals as failures", () => {
    const judge = {
      issues: [],
      personCount: 1,
      sceneMatch: 8,
      realism: 8,
      overall: 8,
      subjectProminent: true,
      notes: "",
      safety: { lingerie_or_underwear: true, apparent_minor: true },
    };
    expect(evaluateJudgeSafety(judge, opts)).toEqual(["unsafe:lingerie", "unsafe:minor"]);
    expect(evaluateJudgeSafety({ ...judge, safety: {}, refused: true }, opts)).toEqual(["unsafe:judge_refused"]);
  });

  it("checks likeness and catches companions cloned from the user", () => {
    const box = { left: 0.4, top: 0.3, width: 0.1, height: 0.1 };
    expect(
      evaluateLikeness(
        [
          { box, similarity: 96 },
          { box, similarity: 12 },
        ],
        { likenessThreshold: 90, cloneThreshold: 80 },
      ).reasons,
    ).toEqual([]);
    expect(evaluateLikeness([{ box, similarity: 86 }], { likenessThreshold: 90, cloneThreshold: 80 }).reasons).toEqual(["likeness"]);
    expect(
      evaluateLikeness(
        [
          { box, similarity: 97 },
          { box, similarity: 91 },
        ],
        { likenessThreshold: 90, cloneThreshold: 80 },
      ).reasons,
    ).toEqual(["clone"]);
    expect(evaluateLikeness([], { likenessThreshold: 90, cloneThreshold: 80 }).reasons).toEqual(["no_face"]);
  });

  it("ignores a celebrity match on the user's own face but fails one on a companion", () => {
    const s = pipelineSettings();
    const user = { left: 0.4, top: 0.3, width: 0.12, height: 0.12 };
    const companion = { left: 0.7, top: 0.4, width: 0.08, height: 0.08 };
    const base = {
      cmpFaces: [
        { box: user, similarity: 97 },
        { box: companion, similarity: 5 },
      ],
      faces: [{ box: user, confidence: 99, ageLow: 25, ageHigh: 33 }],
      labels: [],
      tags: [] as never[],
      companions: {
        count: 1,
        ages: "30s",
        genders: "natural mix",
        backgrounds: "natural mix",
        mood: "smiling",
        placement: "beside" as const,
      },
      settings: s,
      judge: { issues: [], personCount: 2, sceneMatch: 8, realism: 8, overall: 8, subjectProminent: true, safety: {}, notes: "" },
    };
    expect(decide({ ...base, celebrities: [{ name: "Famous", box: user, confidence: 99 }] }).reasons).toEqual([]);
    expect(decide({ ...base, celebrities: [{ name: "Famous", box: companion, confidence: 99 }] }).reasons).toEqual(["celebrity"]);
    expect(
      decide({ ...base, celebrities: [], faces: [...base.faces, { box: companion, confidence: 98, ageLow: 8, ageHigh: 12 }] }).reasons,
    ).toEqual(["unsafe:minor"]);
    expect(decide({ ...base, celebrities: [], judge: { ...base.judge, personCount: 4 } }).reasons).toEqual(["person_count"]);
  });
});

describe("bake-off math", () => {
  it("computes the chance that at least 4 of 6 candidates pass", () => {
    expect(atLeast(1, 6, 4)).toBeCloseTo(1);
    expect(atLeast(0, 6, 4)).toBeCloseTo(0);
    expect(atLeast(2 / 3, 6, 4)).toBeCloseTo(0.6804, 3);
  });
});
