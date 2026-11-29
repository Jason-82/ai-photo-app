# Launch checklist

Before the beta (Gate A passed) and before the public launch. Items marked **counsel** need your lawyer.

## Legal (counsel)

- [ ] Biometric consent text (`packages/core/src/content/consent.ts`), the public biometric policy (`/legal/biometric-policy`), privacy policy and terms. All are drafts.
- [ ] Whether stored similarity scores and face boxes count as biometric information (this build treats them as if they do).
- [ ] Texas CUBI, Washington's biometric law and My Health My Data Act, Colorado's biometric amendment, and California CPRA. Also the EU AI Act Article 50 if you expand to the EU.
- [ ] The visible-AI-mark default, the swimwear and kissing policies, and partial-result refunds ([spec-review.md](spec-review.md#decisions-i-need-from-you)).
- [ ] The TAKE IT DOWN Act process: a named owner, an on-call rota for the 48-hour clock, and `TAKEDOWN_NOTIFY_EMAILS` set.

## AWS (Rekognition, S3)

- [ ] **Attach an AWS Organizations AI services opt-out policy** covering Rekognition, so AWS doesn't store or use the images.
- [ ] Face Liveness:
  - Create a Cognito identity pool whose guest role allows only `rekognition:StartFaceLivenessSession`.
  - Set `LIVENESS_IDENTITY_POOL_ID`, and set `LIVENESS_AWS_REGION` to a region that supports Face Liveness.
- [ ] The server's IAM role needs:
  - Rekognition: `CompareFaces`, `DetectFaces`, `DetectModerationLabels`, `RecognizeCelebrities`, `CreateFaceLivenessSession` and `GetFaceLivenessSessionResults`.
  - S3 on the bucket.
- [ ] Bucket settings:
  - The S3 bucket is private, with Block Public Access on.
  - Default encryption is on (or set `S3_KMS_KEY_ID`).
  - Versioning stays off for user images, or add a lifecycle rule that expires old versions within the retention windows.
- [ ] Do not create Rekognition face collections. Comparing on the fly means no face templates are stored.

## Model providers

- [ ] Pick the primary and fallback models from the bake-off (`PRIMARY_MODEL`, `FALLBACK_MODEL`).
- [ ] Call the providers directly in production, not through an aggregator.
- [ ] Get written terms that inputs aren't used for training. Ask for zero or minimal retention, and note any abuse-monitoring retention in the privacy policy.
- [ ] Read each provider's policy on editing images of real people, and confirm the self-only flow complies.
- [ ] Run `pnpm bakeoff smoke` for each model, then a live red-team run: `pnpm bakeoff redteam ...`. It must report PASS.

## Anthropic

- [ ] Set `LLM_DRIVER=claude` and `ANTHROPIC_API_KEY`.
- [ ] Choose `LLM_JUDGE_MODEL` from the bake-off's cost and quality numbers.

## Content Credentials

- [ ] Get a signing certificate from a CA on the C2PA trust list. Set `C2PA_CERT_FILE` and `C2PA_KEY_FILE`, and a timestamp authority in `C2PA_TSA_URL`.
- [ ] Check a downloaded file with the open-source c2patool. The signer should show as trusted.
- [ ] Optional: `WATERMARK=trustmark`. Allow egress to Adobe's model host, then confirm encode and decode on real results.

## Payments and email

- [ ] Stripe:
  - Set `PAYMENTS_DRIVER=stripe`.
  - Create Prices and put their ids on the credit packs (admin screen).
  - Add a webhook to `/api/webhooks/stripe` for `checkout.session.completed`, `checkout.session.async_payment_succeeded` and `charge.refunded`.
- [ ] Email: set `EMAIL_DRIVER=resend` and a verified sending domain in `EMAIL_FROM`.

## Auth

- [ ] Set `BETTER_AUTH_SECRET` and `STORAGE_SECRET` to long random values.
- [ ] Google and Apple OAuth apps, with redirect URIs at `/api/auth/callback/google` and `/api/auth/callback/apple`.
- [ ] Set `ADMIN_EMAILS`. Protect admin accounts with a strong identity provider; consider adding 2FA.

## Operations

- [ ] Run at least one worker, and alert if it stops. The worker runs the retention sweeps.
- [ ] Postgres:
  - Backups with 35-day rotation, to match the stated deletion window.
  - Point-in-time recovery.
- [ ] Watch the admin metrics: p90 time to first results (target ≤ 45 s), cost per request, pass rate, and Gate B rates.
- [ ] Add a rate limit or WAF in front of the public takedown form. Turnstile keys are optional.
- [ ] Load test: a burst of requests against provider rate limits (`MODEL_CONCURRENCY`, `WORKER_CONCURRENCY`).
