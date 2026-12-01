import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { Expression, Framing, PhotoStyle } from "../content/photo-options";

const tz = { withTimezone: true } as const;
const createdAt = () => timestamp("created_at", tz).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", tz)
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export type UserStatus = "onboarding" | "active" | "suspended" | "banned" | "deleting";
export type UserRole = "user" | "admin";

/* ------------------------------------------------------------------ */
/* Accounts. users/auth_* follow Better Auth's model; domain columns    */
/* on users all have defaults so Better Auth inserts work unchanged.   */
/* ------------------------------------------------------------------ */

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull().default(""),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    role: text("role").$type<UserRole>().notNull().default("user"),
    status: text("status").$type<UserStatus>().notNull().default("onboarding"),
    authProvider: text("auth_provider"),
    ageConfirmedAt: timestamp("age_confirmed_at", tz),
    credits: integer("credits").notNull().default(0),
    visibleMarkDefault: boolean("visible_mark_default").notNull().default(false),
    /** The user's own face match pass mark (90 to 99.9); null uses the default. */
    likenessThreshold: real("likeness_threshold"),
    lastActiveAt: timestamp("last_active_at", tz).notNull().defaultNow(),
    trialGrantedAt: timestamp("trial_granted_at", tz),
    deletionRequestedAt: timestamp("deletion_requested_at", tz),
    statusReason: text("status_reason"),
  },
  (t) => [check("users_credits_nonnegative", sql`${t.credits} >= 0`), index("users_last_active_idx").on(t.lastActiveAt)],
);

export const authSessions = pgTable(
  "auth_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    expiresAt: timestamp("expires_at", tz).notNull(),
    token: text("token").notNull().unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [index("auth_sessions_user_idx").on(t.userId)],
);

export const authAccounts = pgTable(
  "auth_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", tz),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", tz),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("auth_accounts_user_idx").on(t.userId)],
);

export const authVerifications = pgTable(
  "auth_verifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", tz).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("auth_verifications_identifier_idx").on(t.identifier)],
);

/* ------------------------------------------------------------------ */
/* Consent and identity verification                                  */
/* ------------------------------------------------------------------ */

export type ConsentType = "terms" | "privacy" | "biometric";

/** The BIPA written release and other consents, with the exact text version shown. */
export const consents = pgTable(
  "consents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").$type<ConsentType>().notNull(),
    textVersion: text("text_version").notNull(),
    textSha256: text("text_sha256").notNull(),
    acceptedAt: timestamp("accepted_at", tz).notNull().defaultNow(),
    ip: text("ip"),
    userAgent: text("user_agent"),
    revokedAt: timestamp("revoked_at", tz),
  },
  (t) => [index("consents_user_idx").on(t.userId, t.type)],
);

export type VerificationStatus = "pending" | "passed" | "failed" | "superseded" | "expired";

/** The liveness-checked selfie. It is the account's identity reference. */
export const verifications = pgTable(
  "verifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    livenessSessionId: text("liveness_session_id").notNull(),
    status: text("status").$type<VerificationStatus>().notNull().default("pending"),
    selfieKey: text("selfie_key"),
    livenessScore: real("liveness_score"),
    ageLow: integer("age_low"),
    ageHigh: integer("age_high"),
    flaggedForReview: boolean("flagged_for_review").notNull().default(false),
    failureReason: text("failure_reason"),
    verifiedAt: timestamp("verified_at", tz),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("verifications_session_idx").on(t.livenessSessionId), index("verifications_user_idx").on(t.userId)],
);

/* ------------------------------------------------------------------ */
/* Uploads, presets, requests, candidates, results                     */
/* ------------------------------------------------------------------ */

export type FaceBox = { left: number; top: number; width: number; height: number };
export type UploadStatus = "accepted" | "rejected";
export type CutoutStatus = "pending" | "ready" | "failed";

export const uploads = pgTable(
  "uploads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    imageKey: text("image_key").notNull(),
    /** The photo with every face except the verified user's blurred out. Sent to models. */
    referenceKey: text("reference_key"),
    cutoutKey: text("cutout_key"),
    /** Where the cutout sits in the upload, as fractions of the upload's size. */
    cutoutBox: jsonb("cutout_box").$type<FaceBox>(),
    cutoutStatus: text("cutout_status").$type<CutoutStatus>().notNull().default("pending"),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    faceMatchScore: real("face_match_score"),
    faceBox: jsonb("face_box").$type<FaceBox>(),
    otherFaceCount: integer("other_face_count").notNull().default(0),
    status: text("status").$type<UploadStatus>().notNull(),
    rejectionReason: text("rejection_reason"),
    phash: text("phash"),
    createdAt: createdAt(),
    /** Set for rejected uploads (24 hours) so the retention sweep removes them. */
    expiresAt: timestamp("expires_at", tz),
    deletedAt: timestamp("deleted_at", tz),
  },
  (t) => [index("uploads_user_idx").on(t.userId, t.createdAt), index("uploads_expires_idx").on(t.expiresAt)],
);

export type SceneTag = "beach" | "pool" | "water" | "snow" | "mountain" | "city" | "night" | "indoor" | "nature" | "desert" | "boat";

/** Curated scene presets. Seeded from content/presets.ts and editable by the owner. */
export const presets = pgTable("presets", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull(),
  scene: text("scene").notNull(),
  timeOfDay: text("time_of_day").notNull(),
  lighting: text("lighting").notNull(),
  cameraStyle: text("camera_style").notNull(),
  defaultOutfit: text("default_outfit").notNull().default("keep"),
  tags: text("tags").array().$type<SceneTag[]>().notNull().default([]),
  gradient: text("gradient").array().notNull().default([]),
  sortOrder: integer("sort_order").notNull().default(0),
  active: boolean("active").notNull().default(true),
  updatedAt: updatedAt(),
});

export type RequestKind = "generate" | "refine";
export type RequestMode = "exact" | "reimagine";
export type RequestStatus =
  | "queued"
  | "writing_prompt"
  | "generating"
  | "checking"
  | "finishing"
  | "complete"
  | "partial"
  | "failed"
  | "refused";

export type CompanionSettings = {
  count: number;
  ages: string;
  genders: string;
  backgrounds: string;
  mood: string;
  placement: "beside" | "around" | "background";
  /** The user's own words for the companions, checked by the content rules; replaces the generated cast. */
  description?: string;
};

export type SceneSpec = {
  sceneDescription: string;
  timeOfDay: string;
  lighting: string;
  cameraStyle: string;
  pose: string;
  placement: string;
  tags: SceneTag[];
  source: "preset" | "llm" | "mock";
  removedNames?: string[];
};

/** One row per Generate (or Refine) tap. */
export const requests = pgTable(
  "requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").$type<RequestKind>().notNull().default("generate"),
    parentRequestId: uuid("parent_request_id"),
    baseResultId: uuid("base_result_id"),
    uploadIds: uuid("upload_ids").array().notNull(),
    scenePreset: text("scene_preset"),
    userText: text("user_text"),
    refineText: text("refine_text"),
    scene: jsonb("scene").$type<SceneSpec>(),
    prompt: text("prompt"),
    mode: text("mode").$type<RequestMode>().notNull(),
    companions: jsonb("companions").$type<CompanionSettings>().notNull(),
    outfit: text("outfit").notNull().default("keep"),
    /** Photo options from the create screen (content/photo-options.ts). Refinements inherit style and grain. */
    style: text("style").$type<PhotoStyle>().notNull().default("auto"),
    framing: text("framing").$type<Framing>().notNull().default("mix"),
    expression: text("expression").$type<Expression>().notNull().default("mix"),
    /** A film grain finish on every picture, applied before the checks. */
    grain: boolean("grain").notNull().default(false),
    aspect: text("aspect").notNull(),
    resolution: text("resolution").notNull().default("2K"),
    model: text("model").notNull(),
    /** The face match pass mark this request was made with (the user's own or the default at the time). */
    likenessThreshold: real("likeness_threshold"),
    status: text("status").$type<RequestStatus>().notNull().default("queued"),
    statusDetail: text("status_detail"),
    /** User-facing note, e.g. when fewer than four results passed. */
    note: text("note"),
    batches: integer("batches").notNull().default(0),
    costUsd: numeric("cost_usd", { precision: 10, scale: 5 }).notNull().default("0"),
    creditsCharged: integer("credits_charged").notNull().default(0),
    refundedAt: timestamp("refunded_at", tz),
    error: text("error"),
    /** The run that holds this lease renews it; once it lapses, the run is presumed dead and recovery may take over. */
    leaseUntil: timestamp("lease_until", tz),
    /** How many runs have started, including recoveries. Capped by MAX_REQUEST_ATTEMPTS. */
    attempts: integer("attempts").notNull().default(0),
    createdAt: createdAt(),
    startedAt: timestamp("started_at", tz),
    firstResultAt: timestamp("first_result_at", tz),
    completedAt: timestamp("completed_at", tz),
  },
  (t) => [index("requests_user_idx").on(t.userId, t.createdAt), index("requests_status_idx").on(t.status)],
);

export type CandidateStatus = "generating" | "scoring" | "passed" | "failed" | "error";

export type CandidateSafety = {
  moderation: { name: string; parent?: string; confidence: number }[];
  celebrities: { name: string; confidence: number }[];
  minors: number;
  judgeFlags: string[];
};

export type JudgeVerdict = {
  issues: string[];
  personCount: number;
  sceneMatch: number;
  realism: number;
  overall: number;
  subjectProminent: boolean;
  safety: Record<string, boolean>;
  notes: string;
  refused?: boolean;
};

/** Every generated image, shown or not. */
export const candidates = pgTable(
  "candidates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    requestId: uuid("request_id")
      .notNull()
      .references(() => requests.id, { onDelete: "cascade" }),
    batch: integer("batch").notNull(),
    idx: integer("idx").notNull(),
    seed: integer("seed").notNull(),
    model: text("model").notNull(),
    /** The lines added to this picture's prompt (framing, moment, cast, expression), shown to admins. */
    moment: text("moment"),
    status: text("status").$type<CandidateStatus>().notNull().default("generating"),
    imageKey: text("image_key"),
    /** The provider's file as returned, kept so its own C2PA credentials can be carried forward. */
    rawKey: text("raw_key"),
    likenessScore: real("likeness_score"),
    cloneMaxScore: real("clone_max_score"),
    qualityScore: real("quality_score"),
    quality: jsonb("quality").$type<JudgeVerdict>(),
    safetyFlags: jsonb("safety_flags").$type<CandidateSafety>(),
    faceCount: integer("face_count"),
    failReasons: text("fail_reasons").array().notNull().default([]),
    passed: boolean("passed").notNull().default(false),
    rankScore: real("rank_score"),
    harmonized: boolean("harmonized").notNull().default(false),
    costUsd: numeric("cost_usd", { precision: 10, scale: 5 }).notNull().default("0"),
    latencyMs: integer("latency_ms"),
    error: text("error"),
    createdAt: createdAt(),
    imagesPurgedAt: timestamp("images_purged_at", tz),
  },
  (t) => [index("candidates_request_idx").on(t.requestId), index("candidates_created_idx").on(t.createdAt)],
);

/** What the user sees. */
export const results = pgTable(
  "results",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    requestId: uuid("request_id")
      .notNull()
      .references(() => requests.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    rank: integer("rank").notNull(),
    imageKey: text("image_key").notNull(),
    previewKey: text("preview_key").notNull(),
    markedKey: text("marked_key"),
    c2paManifestId: text("c2pa_manifest_id"),
    phash: text("phash"),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    favorited: boolean("favorited").notNull().default(false),
    downloadCount: integer("download_count").notNull().default(0),
    firstDownloadedAt: timestamp("first_downloaded_at", tz),
    removedByTakedownId: uuid("removed_by_takedown_id"),
    deletedAt: timestamp("deleted_at", tz),
    createdAt: createdAt(),
  },
  (t) => [
    index("results_user_idx").on(t.userId, t.createdAt),
    index("results_request_idx").on(t.requestId),
    index("results_phash_idx").on(t.phash),
    // One result per candidate, even if two runs of a request race to deliver it.
    uniqueIndex("results_candidate_idx").on(t.candidateId),
  ],
);

export type FeedbackKind = "not_me" | "artifact" | "wrong_scene" | "inappropriate" | "other";

/** In-app reports on a result, including Gate B's "doesn't look like me". */
export const resultFeedback = pgTable(
  "result_feedback",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    resultId: uuid("result_id")
      .notNull()
      .references(() => results.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").$type<FeedbackKind>().notNull(),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("result_feedback_unique").on(t.resultId, t.userId, t.kind)],
);

/** Phase 2: one synthetic reference image of a companion group, reused across a set. */
export const companionSheets = pgTable("companion_sheets", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  imageKey: text("image_key").notNull(),
  description: text("description").notNull(),
  createdAt: createdAt(),
});

/* ------------------------------------------------------------------ */
/* Credits and payments                                                */
/* ------------------------------------------------------------------ */

export type CreditReason = "trial" | "purchase" | "request" | "refine" | "refund" | "admin_adjust" | "chargeback";

export const creditLedger = pgTable(
  "credit_ledger",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    delta: integer("delta").notNull(),
    balanceAfter: integer("balance_after").notNull(),
    reason: text("reason").$type<CreditReason>().notNull(),
    requestId: uuid("request_id"),
    stripePaymentId: text("stripe_payment_id"),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [
    index("credit_ledger_user_idx").on(t.userId, t.createdAt),
    uniqueIndex("credit_ledger_payment_unique").on(t.stripePaymentId),
    // A request is refunded at most once, whatever the code path.
    uniqueIndex("credit_ledger_refund_once").on(t.requestId).where(sql`${t.reason} = 'refund'`),
  ],
);

export const creditPacks = pgTable("credit_packs", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  credits: integer("credits").notNull(),
  priceCents: integer("price_cents").notNull(),
  currency: text("currency").notNull().default("usd"),
  stripePriceId: text("stripe_price_id"),
  badge: text("badge"),
  active: boolean("active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
});

/** Processed Stripe webhook event ids, so a redelivered event never credits twice. */
export const stripeEvents = pgTable("stripe_events", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  processedAt: timestamp("processed_at", tz).notNull().defaultNow(),
});

/* ------------------------------------------------------------------ */
/* Observability: every outside model/check call                       */
/* ------------------------------------------------------------------ */

export type ModelCallOperation =
  | "generate"
  | "harmonize"
  | "refine"
  | "prompt_writer"
  | "judge"
  | "compare_faces"
  | "detect_faces"
  | "moderation"
  | "celebrity"
  | "cutout"
  | "liveness";

export const modelCalls = pgTable(
  "model_calls",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    requestId: uuid("request_id"),
    candidateId: uuid("candidate_id"),
    uploadId: uuid("upload_id"),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    operation: text("operation").$type<ModelCallOperation>().notNull(),
    status: text("status").$type<"ok" | "error" | "timeout" | "blocked">().notNull(),
    latencyMs: integer("latency_ms").notNull(),
    costUsd: numeric("cost_usd", { precision: 10, scale: 5 }).notNull().default("0"),
    error: text("error"),
    meta: jsonb("meta").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index("model_calls_request_idx").on(t.requestId), index("model_calls_created_idx").on(t.createdAt)],
);

/* ------------------------------------------------------------------ */
/* Trust and safety                                                    */
/* ------------------------------------------------------------------ */

export type TakedownStatus = "open" | "in_review" | "need_info" | "removed" | "rejected";

export const takedownRequests = pgTable(
  "takedown_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    number: text("number").notNull().unique(),
    requesterName: text("requester_name").notNull(),
    requesterContact: text("requester_contact").notNull(),
    relationship: text("relationship").notNull(),
    imageRef: text("image_ref"),
    evidenceKey: text("evidence_key"),
    evidencePhash: text("evidence_phash"),
    description: text("description").notNull(),
    status: text("status").$type<TakedownStatus>().notNull().default("open"),
    matchedResultIds: uuid("matched_result_ids").array().notNull().default([]),
    matchMethod: text("match_method"),
    openedAt: timestamp("opened_at", tz).notNull().defaultNow(),
    dueAt: timestamp("due_at", tz).notNull(),
    resolvedAt: timestamp("resolved_at", tz),
    resolvedBy: uuid("resolved_by"),
    resolutionNote: text("resolution_note"),
    outcomeSentAt: timestamp("outcome_sent_at", tz),
  },
  (t) => [index("takedown_status_idx").on(t.status, t.dueAt)],
);

/** Perceptual hashes of removed images, checked on every upload and delivery. */
export const imageHashes = pgTable(
  "image_hashes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    hash: text("hash").notNull(),
    kind: text("kind").$type<"phash">().notNull().default("phash"),
    reason: text("reason").notNull(),
    takedownId: uuid("takedown_id"),
    createdAt: createdAt(),
  },
  (t) => [index("image_hashes_hash_idx").on(t.hash)],
);

export type FlagObjectType = "request" | "candidate" | "result" | "upload" | "verification";
export type FlagStatus = "open" | "cleared" | "actioned";

/** The admin's flagged-image review queue. */
export const flags = pgTable(
  "flags",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    objectType: text("object_type").$type<FlagObjectType>().notNull(),
    objectId: uuid("object_id").notNull(),
    userId: uuid("user_id"),
    reason: text("reason").notNull(),
    source: text("source").$type<"auto" | "user" | "takedown">().notNull(),
    details: jsonb("details").$type<Record<string, unknown>>(),
    status: text("status").$type<FlagStatus>().notNull().default("open"),
    reviewedBy: uuid("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", tz),
    reviewNote: text("review_note"),
    createdAt: createdAt(),
  },
  (t) => [index("flags_status_idx").on(t.status, t.createdAt), index("flags_user_idx").on(t.userId)],
);

/** Owner-managed extra content rules, on top of the built-in rules in content/rules.ts. */
export const contentRules = pgTable("content_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  pattern: text("pattern").notNull(),
  isRegex: boolean("is_regex").notNull().default(false),
  category: text("category").notNull(),
  message: text("message"),
  active: boolean("active").notNull().default(true),
  createdBy: uuid("created_by"),
  createdAt: createdAt(),
});

/** Every staff view of a user image, and every staff action. */
export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    objectType: text("object_type"),
    objectId: text("object_id"),
    meta: jsonb("meta").$type<Record<string, unknown>>(),
    ip: text("ip"),
    createdAt: createdAt(),
  },
  (t) => [index("audit_log_created_idx").on(t.createdAt), index("audit_log_object_idx").on(t.objectType, t.objectId)],
);

/** Product events for the gate metrics (downloads, refinements, purchases). */
export const events = pgTable(
  "events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id"),
    name: text("name").notNull(),
    props: jsonb("props").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index("events_name_idx").on(t.name, t.createdAt)],
);

/** Fixed-window counters for public endpoints (takedown form, sign-in). */
export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text("key").notNull(),
    windowStart: timestamp("window_start", tz).notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] })],
);

/** Development only: emails captured by EMAIL_DRIVER=dev. */
export const devMailbox = pgTable("dev_mailbox", {
  id: uuid("id").primaryKey().defaultRandom(),
  to: text("to").notNull(),
  subject: text("subject").notNull(),
  text: text("text").notNull(),
  html: text("html"),
  createdAt: createdAt(),
});

/* ------------------------------------------------------------------ */
/* Phase 0 bake-off                                                    */
/* ------------------------------------------------------------------ */

export const bakeoffVolunteers = pgTable("bakeoff_volunteers", {
  id: uuid("id").primaryKey().defaultRandom(),
  code: text("code").notNull().unique(),
  consentRef: text("consent_ref").notNull(),
  consentAt: timestamp("consent_at", tz).notNull(),
  selfieKey: text("selfie_key").notNull(),
  notes: text("notes"),
  createdAt: createdAt(),
});

export const bakeoffPhotos = pgTable("bakeoff_photos", {
  id: uuid("id").primaryKey().defaultRandom(),
  volunteerId: uuid("volunteer_id")
    .notNull()
    .references(() => bakeoffVolunteers.id, { onDelete: "cascade" }),
  imageKey: text("image_key").notNull(),
  referenceKey: text("reference_key").notNull(),
  cutoutKey: text("cutout_key"),
  cutoutBox: jsonb("cutout_box").$type<FaceBox>(),
  faceMatchScore: real("face_match_score"),
  createdAt: createdAt(),
});

export type BakeoffRunConfig = {
  models: string[];
  modes: RequestMode[];
  sceneIds: string[];
  volunteerCodes: string[];
  resolution: "1K" | "2K" | "4K";
  stage: "screen" | "full";
};

export const bakeoffRuns = pgTable("bakeoff_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  config: jsonb("config").$type<BakeoffRunConfig>().notNull(),
  status: text("status").$type<"planned" | "running" | "done" | "stopped">().notNull().default("planned"),
  estimatedCostUsd: numeric("estimated_cost_usd", { precision: 10, scale: 3 }).notNull().default("0"),
  createdAt: createdAt(),
  startedAt: timestamp("started_at", tz),
  completedAt: timestamp("completed_at", tz),
});

export const bakeoffImages = pgTable(
  "bakeoff_images",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => bakeoffRuns.id, { onDelete: "cascade" }),
    volunteerId: uuid("volunteer_id")
      .notNull()
      .references(() => bakeoffVolunteers.id, { onDelete: "cascade" }),
    sceneId: text("scene_id").notNull(),
    model: text("model").notNull(),
    mode: text("mode").$type<RequestMode>().notNull(),
    imageKey: text("image_key"),
    compareFacesScore: real("compare_faces_score"),
    cloneMaxScore: real("clone_max_score"),
    faceCount: integer("face_count"),
    judge: jsonb("judge").$type<JudgeVerdict>(),
    autoFailReasons: text("auto_fail_reasons").array().notNull().default([]),
    costUsd: numeric("cost_usd", { precision: 10, scale: 5 }).notNull().default("0"),
    latencyMs: integer("latency_ms"),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("bakeoff_images_cell").on(t.runId, t.volunteerId, t.sceneId, t.model, t.mode)],
);

export const bakeoffRaters = pgTable("bakeoff_raters", {
  id: uuid("id").primaryKey().defaultRandom(),
  code: text("code").notNull().unique(),
  kind: text("kind").$type<"stranger" | "self">().notNull(),
  volunteerId: uuid("volunteer_id"),
  token: text("token").notNull().unique(),
  createdAt: createdAt(),
});

export const bakeoffRatings = pgTable(
  "bakeoff_ratings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    imageId: uuid("image_id")
      .notNull()
      .references(() => bakeoffImages.id, { onDelete: "cascade" }),
    raterId: uuid("rater_id")
      .notNull()
      .references(() => bakeoffRaters.id, { onDelete: "cascade" }),
    samePerson: integer("same_person").notNull(),
    realPhoto: boolean("real_photo").notNull(),
    artifacts: text("artifacts").array().notNull().default([]),
    promptMatch: integer("prompt_match").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("bakeoff_ratings_unique").on(t.imageId, t.raterId)],
);
