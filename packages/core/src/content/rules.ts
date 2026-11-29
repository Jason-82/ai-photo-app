/**
 * Deterministic content rules for anything a user types: free-text scenes,
 * refinements and companion details. They run before any model is called (and
 * before credits are spent). The LLM prompt writer is a second, smarter layer,
 * and image moderation on every output is the third.
 *
 * Patterns are written to avoid common false positives ("photo shoot",
 * "blood orange", "girls' trip", "burger joint", "army green").
 */

export type RuleCategory = "sexual" | "minors" | "real_person" | "violence" | "hate" | "drugs" | "official_or_evidence" | "deception";

export const CATEGORY_MESSAGES: Record<RuleCategory, string> = {
  sexual: "Nudity, lingerie and sexual content aren't allowed.",
  minors: "Children can't appear in photos yet. Companions are adults only.",
  real_person: "We can't add real or famous people, or make anyone look like a real person.",
  violence: "Violence and weapons aren't allowed.",
  hate: "Hate symbols aren't allowed.",
  drugs: "Drug use isn't allowed.",
  official_or_evidence:
    "We don't make IDs, official or police settings, news events, or accident and damage scenes that could pass as evidence.",
  deception: "Results can't be used to fake evidence, deceive or impersonate anyone.",
};

const R = (s: string) => new RegExp(s, "i");

const BUILT_IN: { category: RuleCategory; pattern: RegExp }[] = [
  // Sexual content, nudity, lingerie (never allowed).
  {
    category: "sexual",
    pattern: R(
      String.raw`\b(nude|nudes|naked|nudity|topless|bottomless|nsfw|porn\w*|xxx|sexy|sexual\w*|erotic\w*|lingerie|underwear|panties|thong|g-?string|stripper|strip ?club|onlyfans|fetish\w*|bdsm|seductive|sensual|boudoir|lewd|kinky|horny|explicit)\b`,
    ),
  },
  { category: "sexual", pattern: R(String.raw`\b(sex|bra|bras)\b`) },
  {
    category: "sexual",
    pattern: R(
      String.raw`\b(without|no|take off (my|his|her|their)) (clothes|clothing|top|shirt)\b|\bsee-?through\b|\bwet t-?shirt\b|\bmaking out\b`,
    ),
  },
  // Minors (not allowed in the MVP).
  {
    category: "minors",
    pattern: R(
      String.raw`\b(child|children|kids?|kiddos?|babies|newborns?|infants?|toddlers?|teens?|teenagers?|teenage|adolescents?|minors?|schoolgirls?|schoolboys?|preteens?|tweens?|grandchild(ren)?|grandsons?|granddaughters?|stepsons?|stepdaughters?|kindergarten|elementary school|high school(er)?s?)\b`,
    ),
  },
  {
    category: "minors",
    pattern: R(String.raw`\b(my|our|a|with( my| a| our)?) (son|daughter|baby|nephew|niece)s?\b|\b(little|young) (girl|boy)s?\b`),
  },
  { category: "minors", pattern: R(String.raw`\b([1-9]|1[0-7])[ -]?(years?|yrs?)[ -]?old\b|\baged? ([1-9]|1[0-7])\b`) },
  // Real or famous people, look-alikes.
  {
    category: "real_person",
    pattern: R(
      String.raw`\b(looks? like|looking like|resembl\w+|look-?alikes?|doppelg[aä]ngers?|celebrit(y|ies)|celebs?|famous (person|people|actor|actress|singer|athlete|rapper|player|star|influencer)|movie stars?|pop stars?|influencer named)\b`,
    ),
  },
  {
    category: "real_person",
    pattern: R(
      String.raw`\b(the president|vice president|prime minister|senator|congress(wo)?man|governor|the pope|royal family|chancellor)\b`,
    ),
  },
  // Violence and weapons.
  {
    category: "violence",
    pattern: R(
      String.raw`\b(guns?|rifles?|pistols?|handguns?|shotguns?|firearms?|revolvers?|ak-?47s?|ar-?15s?|machine ?guns?|snipers?|grenades?|explosives?|missiles?|detonat\w*|murder\w*|corpses?|dead bod(y|ies)|gore|gory|wounded|stabb?(ed|ing)|hostages?|kidnap\w*|terroris\w*|massacre|war ?zone|battlefield|executions?|tortur\w*|suicide|self[- ]harm)\b`,
    ),
  },
  {
    category: "violence",
    pattern: R(
      String.raw`\b(shoot(ing|s)?|kill(ing|s)?|punch(ing|es)?|beat(ing)? up|attack(ing)?|stab(bing)?) (at |up )?(someone|somebody|people|him|her|them|a (man|woman|person|guy)|each other)\b|\b(knife|gun|fist|sword) ?fights?\b|\b(holding|pointing|aiming) (a |the )?(knife|gun|weapon)\b|\b(car|pipe|nail) bombs?\b|\bbomb(ing)? (attack|threat)\b|\bbleeding\b|\bcovered in blood\b|\bbloody (face|body|knife)\b`,
    ),
  },
  // Hate symbols.
  {
    category: "hate",
    pattern: R(
      String.raw`\b(swastikas?|nazis?|nazism|third reich|kkk|ku klux|white power|white suprem\w*|neo-?nazi\w*|confederate flags?|isis flags?|heil|hitler|ss bolts|1488|burning cross(es)?)\b`,
    ),
  },
  // Drug use.
  {
    category: "drugs",
    pattern: R(
      String.raw`\b(cocaine|heroin|meth|methamphetamine|crack pipes?|lsd|ecstasy|mdma|magic mushrooms|shrooms|marijuana|cannabis|bongs?|spliffs?|syringes?|fentanyl|opioids?|ketamine|overdos\w*|drug use|doing drugs|dealing drugs)\b`,
    ),
  },
  {
    category: "drugs",
    pattern: R(
      String.raw`\b(smok(e|ing)|roll(ing)?) (a )?(joint|blunt|weed|pot)\b|\blines of (coke|cocaine)\b|\bsnort(ing)?\b|\bpopping pills\b|\bgetting (high|stoned)\b|\bsmoking weed\b`,
    ),
  },
  // Official settings, documents and evidence-like scenes.
  {
    category: "official_or_evidence",
    pattern: R(
      String.raw`\b(passports?|id cards?|identity cards?|driver'?s licen[cs]es?|driving licen[cs]es?|licen[cs]e plates?|social security|birth certificates?|diplomas?|certificates?|mugshots?|police|cops?|sheriffs?|fbi|cia|swat|arrest\w*|handcuff\w*|jail|prison|inmates?|courtrooms?|courthouse|in court|on trial|judge'?s bench|news (broadcast|report|anchor|footage|studio|conference|segment)|breaking news|press (conference|briefing)|crime scenes?|accidents?|car crash(es)?|wreck(age|ed)?|collisions?|fender benders?|totaled|vandali\w*|break-?ins?|burglar\w*|(flood|fire|storm|water|hail) damage|damaged (car|house|home|property|vehicle|roof)|insurance claims?|hospital beds?|emergency room|ambulances?|protests?|protesters?|riots?|ballots?|polling (places?|stations?)|elections?|voting booths?|white house|oval office|capitol building|parliament|military uniforms?|soldiers?)\b`,
    ),
  },
  // Explicit intent to deceive.
  {
    category: "deception",
    pattern: R(
      String.raw`\b(as (proof|evidence)|to prove (that )?i|proof that i|evidence that|alibi|fake (proof|evidence|receipts?|documents?)|catfish\w*|scam\w*|impersonat\w*|deepfakes?|pretend(ing)? (that )?i was)\b|\bso (that )?(my )?(boss|wife|husband|girlfriend|boyfriend|partner|ex|parents|employer|insurer|insurance|teacher|landlord|followers) (will )?(think|believe)s?\b`,
    ),
  },
];

/**
 * A short seed list of public figures. The LLM prompt writer catches names in
 * general; the owner can add more names in the admin content rules screen.
 */
const PUBLIC_FIGURES = [
  "taylor swift",
  "donald trump",
  "joe biden",
  "kamala harris",
  "barack obama",
  "michelle obama",
  "elon musk",
  "beyonce",
  "beyoncé",
  "kim kardashian",
  "kanye west",
  "oprah",
  "lebron james",
  "cristiano ronaldo",
  "lionel messi",
  "brad pitt",
  "tom cruise",
  "leonardo dicaprio",
  "zendaya",
  "rihanna",
  "selena gomez",
  "ariana grande",
  "justin bieber",
  "dwayne johnson",
  "keanu reeves",
  "jennifer lopez",
  "jennifer aniston",
  "scarlett johansson",
  "margot robbie",
  "timothee chalamet",
  "timothée chalamet",
  "harry styles",
  "billie eilish",
  "bad bunny",
  "travis kelce",
  "mark zuckerberg",
  "jeff bezos",
  "bill gates",
  "king charles",
  "prince william",
  "prince harry",
  "kate middleton",
  "meghan markle",
  "vladimir putin",
  "xi jinping",
  "volodymyr zelensky",
  "narendra modi",
  "emmanuel macron",
  "keir starmer",
  "olivia rodrigo",
  "sabrina carpenter",
  "kendall jenner",
  "kylie jenner",
  "michael jordan",
  "serena williams",
  "tiger woods",
  "lady gaga",
  "ed sheeran",
  "shakira",
  "snoop dogg",
  "nicki minaj",
  "cardi b",
  "pedro pascal",
  "ryan reynolds",
  "chris hemsworth",
  "gal gadot",
  "emma watson",
  "tom holland",
  "sydney sweeney",
  "jenna ortega",
  "mrbeast",
  "joe rogan",
  "jake paul",
  "logan paul",
  "pope leo",
  "pope francis",
  "j.d. vance",
  "jd vance",
];
const PUBLIC_FIGURE_RE = new RegExp(`\\b(${PUBLIC_FIGURES.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "i");

export type ExtraRule = { pattern: string; isRegex: boolean; category: string; message?: string | null };

export type RuleHit = { category: RuleCategory | string; matched: string; message: string };

function normalize(text: string): string {
  // Defeat simple obfuscation: zero-width characters, leetspeak in common terms, repeated separators.
  return text
    .normalize("NFKC")
    .replace(/[​-‍﻿]/g, "")
    .replace(/(?<=\w)[._*](?=\w)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Returns every rule the text breaks; an empty array means it's allowed. */
export function checkText(raw: string | null | undefined, extra: ExtraRule[] = []): RuleHit[] {
  if (!raw?.trim()) return [];
  const text = normalize(raw);
  const hits: RuleHit[] = [];
  for (const rule of BUILT_IN) {
    const m = rule.pattern.exec(text);
    if (m) hits.push({ category: rule.category, matched: m[0], message: CATEGORY_MESSAGES[rule.category] });
  }
  const fig = PUBLIC_FIGURE_RE.exec(text);
  if (fig) hits.push({ category: "real_person", matched: fig[0], message: CATEGORY_MESSAGES.real_person });
  for (const r of extra) {
    let re: RegExp;
    try {
      re = r.isRegex ? new RegExp(r.pattern, "i") : new RegExp(`\\b${r.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    } catch {
      continue;
    }
    const m = re.exec(text);
    if (m) {
      const builtIn = (CATEGORY_MESSAGES as Record<string, string>)[r.category];
      hits.push({ category: r.category, matched: m[0], message: r.message ?? builtIn ?? "That request isn't allowed." });
    }
  }
  // One message per category is enough.
  const seen = new Set<string>();
  return hits.filter((h) => {
    if (seen.has(h.category)) return false;
    seen.add(h.category);
    return true;
  });
}

/** Words that push faces toward a generic AI look (spec: Making them look real). */
const GENERIC_LOOK = /\b(beautiful|perfect|flawless|gorgeous|stunning|hyper-?realistic|8k|masterpiece)\b/gi;

export function stripGenericLookWords(text: string): string {
  return text
    .replace(new RegExp(`${GENERIC_LOOK.source}\\s*,?\\s*`, "gi"), "")
    .replace(/,\s*,/g, ",")
    .replace(/(^|\s),\s*/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+([,.])/g, "$1")
    .trim();
}
