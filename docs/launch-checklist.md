# Launch checklist

Before the beta (Gate A passed) and before the public launch. Items marked **counsel** need your lawyer.

## Legal (counsel)

- [ ] Biometric consent text (`packages/core/src/content/consent.ts`), the public biometric policy (`/legal/biometric-policy`), privacy policy and terms. All are drafts.
- [ ] Whether stored similarity scores and face boxes count as biometric information (this build treats them as if they do).
- [ ] Texas CUBI, Washington's biometric law and My Health My Data Act, Colorado's biometric amendment, and California CPRA. Also the EU AI Act Article 50 if you expand to the EU.
- [ ] The visible-AI-mark default, the swimwear and kissing policies, and partial-result refunds ([spec-review.md](spec-review.md#decisions-i-need-from-you)).
- [ ] The TAKE IT DOWN Act process: a named owner, an on-call rota for the 48-hour clock, and `TAKEDOWN_NOTIFY_EMAILS` set.
- [ ] Re-consent: if the consent text changes after launch (a new processor, say), decide whether existing users must accept it again. Today the app records the exact version and a hash of the text, but only asks users who haven't consented at all.
- [ ] Data processing agreements with every processor named in the consent text and policies: AWS, Supabase (its DPA treats biometric data as sensitive data and requires your explicit consent first), Vercel, the image-model providers, Anthropic, Stripe and Resend.

## AWS (Rekognition, S3)

- [ ] **Attach an AWS Organizations AI services opt-out policy** covering Rekognition, so AWS doesn't store or use the images.
- [ ] Face Liveness:
  - Create a Cognito identity pool whose guest role allows only `rekognition:StartFaceLivenessSession`.
  - Set `LIVENESS_IDENTITY_POOL_ID`, and set `LIVENESS_AWS_REGION` to a region that supports Face Liveness.
- [ ] The server's IAM role needs:
  - Rekognition: `CompareFaces`, `DetectFaces`, `DetectModerationLabels`, `RecognizeCelebrities`, `CreateFaceLivenessSession` and `GetFaceLivenessSessionResults`.
  - S3 on the bucket, if you store files in S3 rather than Supabase Storage.
- [ ] If you store files in S3, bucket settings:
  - The S3 bucket is private, with Block Public Access on.
  - Default encryption is on (or set `S3_KMS_KEY_ID`).
  - Versioning stays off for user images, or add a lifecycle rule that expires old versions within the retention windows.
- [ ] Do not create Rekognition face collections. Comparing on the fly means no face templates are stored.
- [ ] Calibrate the default face match pass mark (`LIKENESS_THRESHOLD`, 99 when unset) on real requests, as in the Face Check Spec: sort 15 to 20 pictures by eye into "me" and "not me", then take the best "not me" score plus 0.1, as long as it's at or below the lowest "me" score. The admin face check panel under each request shows the scores. Recalibrate when the image model changes.
- [ ] Watch cost per request once users can pick a strict pass mark (up to 99.9): a request whose pictures all miss it makes two full batches and then refunds the credit.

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

- [ ] Decide with counsel whether downloads carry Content Credentials (`CONTENT_CREDENTIALS`, on by default). `off` is accepted only in private test mode, because the consent text, terms and onboarding promise AI labels; to launch without them, change those texts with counsel (bump the consent version) and the deploy check. Machine-readable AI labels are expected under EU AI Act Article 50 (from August 2026) and, for large providers, California's AI Transparency Act. Social apps such as Instagram and TikTok read them to label posts as AI.
- [ ] Get a signing certificate from a CA on the C2PA trust list. Set `C2PA_CERT_PEM` and `C2PA_KEY_PEM` (on Vercel; `C2PA_CERT_FILE` and `C2PA_KEY_FILE` work on other hosts), and a timestamp authority in `C2PA_TSA_URL`.
- [ ] Keep `@contentauth/c2pa-node` at 0.9.8 unless a newer release's Linux binary needs `GLIBCXX_3.4.29` or lower. 0.9.9 and later need GCC 12's C++ runtime, which Vercel's Amazon Linux 2023 doesn't have. The deploy step and `test/vercel.test.ts` check this.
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

## Vercel and Supabase

See [deploy-vercel-supabase.md](deploy-vercel-supabase.md).

- [ ] `/api/health` reports `"ok": true` on production.
- [ ] Remove `ALLOW_MOCK_DRIVERS_IN_PRODUCTION` and `C2PA_DEV_CERTS`; the build refuses mock providers without the first.
- [ ] Deployment Protection: back to the default (previews only) once the demo is over.
- [ ] Function CPU set to Performance; functions in the same region as the Supabase project.
- [ ] Vercel's **Cron Jobs** page shows the three schedules, and `/api/cron/sweep` runs every 15 minutes (check the logs).
- [ ] Supabase: Enforce SSL on; optionally paste its CA certificate into `DATABASE_CA_CERT` so the server's certificate is verified too.
- [ ] Previews get their own Supabase project once anyone else pushes branches.

## Operations

- [ ] Background jobs: on Vercel, the recovery cron restarts stuck jobs every minute (watch for repeated `[jobs] recovering` log lines). Elsewhere, run at least one worker and alert if it stops; the worker runs the retention sweeps.
- [ ] Postgres:
  - Backups. Supabase Pro keeps daily backups for 7 days, which is inside the stated 35-day window. They cover the database only, not Storage files.
  - Point-in-time recovery: a Supabase add-on (about $100 a month for 7 days).
- [ ] Watch the admin metrics: p90 time to first results (target ≤ 45 s), cost per request, pass rate, and Gate B rates.
- [ ] Add a rate limit or WAF in front of the public takedown form. Turnstile keys are optional.
- [ ] Load test: a burst of requests against provider rate limits (`MODEL_CONCURRENCY`, `WORKER_CONCURRENCY`), and on Vercel against Supabase's pooler client limit (200 on Micro; `DATABASE_POOL_MAX` per instance).
