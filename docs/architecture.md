# Architecture

A Next.js web app (UI and API), background jobs, Postgres, and private object storage. Outside services sit behind drivers, as the spec asks, so models can be swapped by configuration.

Jobs run one of two ways (`JOB_RUNNER`), described under [Background jobs](#background-jobs): on a Node worker with a pg-boss queue (the default locally), or inside the web app's own functions with Vercel Cron (the default on Vercel; see [deploy-vercel-supabase.md](deploy-vercel-supabase.md)).

```
browser ──► apps/web (Next.js)
              │ creates rows, spends credits, enqueues jobs, serves signed links
              ▼
           Postgres ◄──► apps/worker (pg-boss)
              ▲             │ runs the pipeline, cutouts, deletions, sweeps
              │             ▼
              └──── packages/core ──► image models, Rekognition, Claude, BiRefNet,
                                     Stripe, email, S3 (each behind a driver)
```

## Request lifecycle (the spec's seven steps)

| Step | Where | Notes |
|---|---|---|
| 1. Check the upload | `pipeline/uploads.ts` `processUpload` (synchronous, in the API) | Normalize (rotate, strip EXIF and GPS, cap at 2048 px). Check the pHash blocklist, moderation, then CompareFaces against the selfie (≥ 95). Other faces are pixelated in the copy models receive. |
| 2. Cut out the user | `runCutout` (worker job, right after upload) | Crop to the matched person, segment (BiRefNet), erase other faces from the alpha, trim. |
| 3. Write the scene prompt | `pipeline/run.ts` `prepareScene` | Presets use curated text with no LLM call. Free text goes to the Claude writer (structured output, user text treated as data), and its output is re-checked by the deterministic rules. |
| 4. Generate candidates | `produceCandidate` × 6 in parallel, with a batch deadline | Keep me exact: canvas, edit mask, background generation, then paste back the original pixels (optionally color-matched). Reimagine: references plus prompt, and each picture gets its own candid moment (`momentFor`, face toward the camera, unless Claude wrote the pose from the user's words). With `COMPARE_MODELS`, an admin's pictures take turns across those models, with matching moments. |
| 5. Score | `pipeline/score.ts` | In parallel: CompareFaces (likeness and the clone check), DetectFaces (ages), moderation, celebrity recognition, and the Claude vision judge. `decide()` applies the policy. Likeness is the best match against the verified selfie and up to three of the request's photos (`pipeline/likeness.ts`: each cropped to the face and re-checked against the selfie first), held to the request's pass mark: the user's own (90 to 99.9, in Settings) or the default, 99 with Rekognition. |
| 6. Pick and label | `pipeline/deliver.ts` | Best four by rank. The optional model harmonization pass, with face paste-back, runs only for those four. Every file gets C2PA (full and preview) unless `CONTENT_CREDENTIALS=off`; the optional watermark comes first. pHash is indexed for takedowns (they fall back to it when a file has no C2PA). |
| 7. Refine | `createRefinement` → the same run with `kind = "refine"` | The chosen result is the base, the original references always come along, and likeness is always checked against the verified selfie. |

Admins see every candidate of their requests, with its face score, model and reasons, under the results ("Face check · admins only"): the way to pick a pass mark by eye.

If fewer than four pass, a second batch runs (`MAX_BATCHES`). Zero passes refunds the credit automatically. A request is idempotent: a retried job resumes and keeps candidates that already passed.

## Background jobs

| Job | Started by | State it resumes from |
|---|---|---|
| Generate or refine (`request-run`) | `createRequest`, `createRefinement` | The request row and its candidates |
| Cutout (`upload-cutout`) | An accepted upload | `uploads.cutout_status` |
| Account deletion (`account-delete`) | `DELETE /api/account` | `users.status = 'deleting'` |

`jobs/index.ts` `dispatch()` starts a job:

- **`queue`:** sends it to pg-boss for `apps/worker`.
- **`inline`:** runs it in the current function after the response, through Next.js `after()`. Each route that starts one sets `maxDuration = 300`.

Either way a function or worker can die mid-job, so:

- **Leases:** a request run takes a lease on its row (90 s, renewed every 30 s). A second run, such as a retry or a recovery, does nothing while a live run holds it.
- **Recovery:** `recoverJobs()` restarts requests whose lease lapsed or that nobody claimed, cutouts still pending after 3 minutes, and deletions still pending after 10.
  - It runs every minute: from `/api/cron/recover` on Vercel, and from a pg-boss schedule on the worker.
  - A run resumes where the last one stopped, keeping candidates that already passed.
- **Attempts:** after `MAX_REQUEST_ATTEMPTS` interrupted runs (default 3), the request ends. It's partial (and charged) if some photos were delivered, otherwise failed with the credit refunded.
- **Fencing:** every write a run makes checks it still holds the request, so a run that lost its lease stops instead of overwriting a newer one. Refunds lock the request row, and each candidate can become at most one result.

The schedules (retention sweeps every 15 minutes, takedown alerts hourly) live in `scheduled.ts` and run from pg-boss on the worker, or from Vercel Cron (`apps/web/vercel.json`, authorized by `CRON_SECRET`).

## Drivers

| Concern | Interface | Implementations |
|---|---|---|
| Image models | `models/types.ts` `ImageModelDriver`; `models/adapter.ts` `generateImages()` | mock, Gemini, OpenAI, OpenRouter, fal, BytePlus (Seedream), xAI. Catalog in `models/catalog.ts`, overridable via `MODEL_CATALOG_FILE`. |
| Face and safety checks | `checks/types.ts` `FaceService` | Rekognition, mock |
| Liveness | `LivenessService` | Rekognition Face Liveness (with Amplify in the browser), mock (camera snapshot) |
| LLM | `llm/index.ts` `Llm` | Claude (structured outputs, low effort, server-side refusal fallback), mock |
| Cutout | `cutout/index.ts` | mock, HTTP (services/cutout), fal BiRefNet |
| Storage | `storage/index.ts` | Supabase Storage (private bucket, secret key on the server), S3 or R2 or MinIO, local (AES-GCM encrypted, HMAC-signed links) |
| Payments | `payments/index.ts` | Stripe Checkout and webhooks, mock checkout |
| Email | `email/index.ts` | Resend, dev mailbox |

Every outside call goes through `telemetry.ts` `tracked()`, which writes provider, model, operation, status, latency and cost to `model_calls`.

## Mock drivers

The mock image model draws a placeholder scene and stamps a few color cells in a corner that tell the mock checks what to "find": likeness, clone, celebrity, minor, unsafe. Failure rates come from `MOCK_*` settings, so every path (second batch, partial results, refunds, flags) can be exercised without keys. Real photos have no cells and count as an ordinary matching face.

## Data

The schema is in `packages/core/src/db/schema.ts`; migrations are in `packages/core/drizzle/`. It has every table from the spec plus the additions explained in [spec-review.md](spec-review.md#architecture-data-model-and-api). Storage keys sit under `users/{id}/`, so deleting an account is one prefix delete.

## Security notes

- Sessions use Better Auth (magic link, Google, Apple) with HTTP-only cookies.
- State-changing API calls check the request's origin.
- All images are private: signed links expire after 10 minutes by default (5 minutes for downloads, 2 minutes for admin views).
- Every staff view of a user image is written to `audit_log`.
- Rate limits cover uploads, liveness attempts, sign-in emails and the public takedown form (optionally Cloudflare Turnstile).
- In production the app refuses to start with mock drivers or default secrets. The exception is `ALLOW_MOCK_DRIVERS_IN_PRODUCTION=true`, for demos, which allows an all-mock setup only and is refused once a real image model is set.
- On Supabase, every table has row level security on and Supabase's API roles have no access (migration `0002_rls_lockdown`). The app connects to Postgres directly as the tables' owner and never uses Supabase's Data API.
- Database connections use TLS for any non-local host (`DATABASE_SSL`), verified against `DATABASE_CA_CERT` when it's set.

## Retention (every 15 minutes: the worker, or Vercel Cron)

| Data | Rule | Code |
|---|---|---|
| Candidate images and rejected uploads | Deleted after 24 h | `retention/sweep.ts` `sweepTemporary` |
| Selfie, face scores and uploads | Deleted after 12 months without activity; the user must re-verify | `sweepInactive` |
| Takedown records | Deleted 3 years after resolution | `sweepTakedowns` |
| Accounts | Deleted on request: storage prefix, then the user row (cascades) | `account.ts` |
