import { createHash } from "node:crypto";
import { env } from "../env";

/**
 * Consent texts shown at signup. DRAFTS: counsel must review the biometric
 * notice and release (BIPA, Texas CUBI, Washington) before the beta. Bump the
 * version whenever the text changes; the exact version and a hash of the text
 * are stored with each acceptance.
 */
export const BIOMETRIC_CONSENT_VERSION = "2026-11-draft-1";
export const TERMS_VERSION = "2026-11-draft-1";

export function biometricConsentText(): string {
  const app = env().APP_NAME;
  return `How ${app} uses your face data

To make sure only you can create photos of yourself, ${app} uses face analysis provided by Amazon Web Services (AWS) as our processor:

• Once, at signup, we take a live selfie and check that it's a real, present person (a liveness check). That selfie becomes your identity reference.
• Each photo you upload is compared with your selfie. Photos that don't match you are rejected.
• Each generated image is compared with your selfie to check it still looks like you, and every face in it is checked against a database of public figures so we never show you a look-alike of a real famous person.

These comparisons scan face geometry. We do not build or store face templates; images are compared when needed and the results are kept only as similarity scores.

How long we keep it: your selfie and face-comparison data are deleted when you delete your account, or after 12 months without activity, whichever comes first (and never later than 3 years after your last interaction, as Illinois law requires). Photos that fail the check are deleted within 24 hours.

We never sell, lease or trade your face data or profit from it, and we share it only with AWS to perform these checks. Our full biometric data policy and retention schedule are public at /legal/biometric-policy.

By checking the box, you give your written consent to ${app} and AWS collecting, storing and using your face geometry as described above. You can withdraw consent at any time by deleting your account.`;
}

export function termsSummaryText(): string {
  return `You may only upload photos of yourself. You may not use ${env().APP_NAME} to deceive, impersonate anyone, fabricate evidence, or harass anyone. Every image is labeled as made with AI. Nudity, sexual content, children, real public figures, violence, hate symbols, drug use, fake documents and evidence-like scenes are not allowed.`;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
