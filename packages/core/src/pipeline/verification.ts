import { and, eq, ne } from "drizzle-orm";
import { getFaceService, getLivenessService } from "../checks";
import { grantCredits } from "../credits/ledger";
import { getDb } from "../db/client";
import { flags, users, verifications } from "../db/schema";
import { env } from "../env";
import { NotFoundError, UserError } from "../errors";
import { recordEvent } from "../events";
import { normalizePhoto } from "../images/process";
import { getStorage, keys } from "../storage";
import { tracked } from "../telemetry";
import { getUser, hasConsent } from "../users";
import { REKOGNITION_PRICE } from "./settings";

/** Step 1 of the selfie check: create a liveness session bound to this user. */
export async function startLiveness(userId: string) {
  const user = await getUser(userId);
  if (!user.ageConfirmedAt) throw new UserError("age_required", "Confirm you're 18 or older first.", 409);
  // BIPA: written consent before any face scan.
  if (!(await hasConsent(userId, "biometric"))) throw new UserError("consent_required", "Accept the face-data consent first.", 409);
  const svc = getLivenessService();
  const session = await svc.createSession();
  await getDb().insert(verifications).values({ userId, provider: svc.provider, livenessSessionId: session.sessionId, status: "pending" });
  return { ...session, identityPoolId: env().LIVENESS_IDENTITY_POOL_ID };
}

/**
 * Step 2: read the liveness result from the provider (never from the client),
 * keep the reference frame as the account's identity selfie, activate the
 * account and grant the free trial once.
 */
export async function completeLiveness(userId: string, sessionId: string) {
  const db = getDb();
  const [v] = await db
    .select()
    .from(verifications)
    .where(and(eq(verifications.livenessSessionId, sessionId), eq(verifications.userId, userId)));
  if (!v) throw new NotFoundError("Liveness session not found");
  if (v.status !== "pending") throw new UserError("already_completed", "This selfie check was already completed.", 409);

  const svc = getLivenessService();
  const result = await tracked(
    undefined,
    { provider: svc.provider, model: "face-liveness", operation: "liveness" },
    () => svc.getResult(sessionId),
    () => (svc.provider === "mock" ? 0 : REKOGNITION_PRICE.liveness),
  );
  const fail = async (reason: string, message: string) => {
    await db.update(verifications).set({ status: "failed", failureReason: reason }).where(eq(verifications.id, v.id));
    throw new UserError(`liveness_${reason}`, message, 422);
  };
  if (result.status !== "SUCCEEDED") return fail("not_completed", "The selfie check didn't finish. Please try again.");
  if (result.confidence < env().LIVENESS_MIN_CONFIDENCE || !result.referenceImage) {
    return fail("low_confidence", "We couldn't confirm a live selfie. Try again in good light, facing the camera.");
  }

  const selfie = await normalizePhoto(result.referenceImage, 1600);
  const face = getFaceService();
  const faces = await tracked(
    undefined,
    { provider: face.provider, model: "detect-faces", operation: "detect_faces" },
    () => face.detectFaces(selfie.buffer),
    () => (face.provider === "mock" ? 0 : REKOGNITION_PRICE.image),
  );
  if (faces.length !== 1)
    return fail("faces", faces.length ? "Only you should be in the selfie." : "We couldn't see your face clearly. Try again.");
  const f = faces[0]!;

  // Age backstop for the self-declared 18+ confirmation. Estimates are noisy,
  // so a clear "under 18" blocks pending review and a borderline one is flagged.
  const clearlyMinor = (f.ageHigh ?? 99) < 18;
  const borderline = !clearlyMinor && (f.ageLow ?? 99) < 18;

  const selfieKey = keys.selfie(userId, v.id);
  await getStorage().put(selfieKey, selfie.buffer, "image/jpeg");

  await db.transaction(async (tx) => {
    // A new selfie replaces the old one as the identity reference.
    const old = await tx
      .select({ id: verifications.id, key: verifications.selfieKey })
      .from(verifications)
      .where(and(eq(verifications.userId, userId), eq(verifications.status, "passed"), ne(verifications.id, v.id)));
    for (const o of old) {
      if (o.key) await getStorage().delete(o.key);
      await tx.update(verifications).set({ status: "superseded", selfieKey: null }).where(eq(verifications.id, o.id));
    }
    await tx
      .update(verifications)
      .set({
        status: clearlyMinor ? "failed" : "passed",
        failureReason: clearlyMinor ? "age_review" : null,
        selfieKey,
        livenessScore: result.confidence,
        ageLow: f.ageLow,
        ageHigh: f.ageHigh,
        flaggedForReview: clearlyMinor || borderline,
        verifiedAt: new Date(),
      })
      .where(eq(verifications.id, v.id));
    if (clearlyMinor || borderline) {
      await tx.insert(flags).values({
        objectType: "verification",
        objectId: v.id,
        userId,
        reason: clearlyMinor ? "possible_minor_blocked" : "possible_minor",
        source: "auto",
        details: { ageLow: f.ageLow, ageHigh: f.ageHigh },
      });
    }
    if (clearlyMinor) return;
    const user = await getUser(userId);
    if (user.status === "onboarding") await tx.update(users).set({ status: "active" }).where(eq(users.id, userId));
    if (!user.trialGrantedAt && env().TRIAL_CREDITS > 0) {
      await grantCredits(tx, userId, env().TRIAL_CREDITS, "trial", { note: "free trial after selfie check" });
      await tx.update(users).set({ trialGrantedAt: new Date() }).where(eq(users.id, userId));
    }
  });
  if (clearlyMinor) {
    throw new UserError("age_review", "We need to review your selfie check before you can continue. We'll email you.", 422);
  }
  await recordEvent(userId, "verified", { provider: svc.provider });
  return { verificationId: v.id };
}

export async function loadSelfie(userId: string): Promise<Buffer> {
  const [v] = await getDb()
    .select({ key: verifications.selfieKey })
    .from(verifications)
    .where(and(eq(verifications.userId, userId), eq(verifications.status, "passed")))
    .limit(1);
  if (!v?.key) throw new UserError("not_verified", "Please complete the selfie check again.", 409);
  return getStorage().get(v.key);
}
