# Elsewhere: AI scene photos of you

A mobile-first web app that turns photos of yourself into realistic photos of you somewhere else, optionally with AI-generated adult companions. It is built from the [AI Scene Photo App build spec](docs/spec-review.md#notes-by-spec-section) ("Elsewhere" is the working name; change `APP_NAME`).

- **Phase 1 (MVP)** is complete and runs end to end:
  - Accounts with a liveness selfie and the self-only rule.
  - Upload checks, scene presets and free text, and companions.
  - Both modes (Keep me exact and Reimagine), with six candidates scored for likeness, quality and safety and the best four shown.
  - Refinement, C2PA-labeled downloads, credits with Stripe, and takedowns.
  - Retention, account deletion, and the admin screens.
- **Phase 0 (model bake-off)** has its own tooling: `pnpm bakeoff`.
- **Every outside service sits behind a driver,** with a mock for each. The whole app runs locally with no API keys; switch drivers in `.env` when you have keys.

**Read [docs/spec-review.md](docs/spec-review.md) first.** It has the critique of the spec, the decisions that need your input, and the status of each acceptance criterion.

| | |
|---|---|
| ![Create](docs/screenshots/04-create-scene.jpg) | ![Results](docs/screenshots/07-results.jpg) |
| ![Options](docs/screenshots/06-create-options.jpg) | ![Admin](docs/screenshots/08-admin-metrics.jpg) |

(Screenshots use the mock image model, which draws placeholder scenes.)

## Deploy on Vercel and Supabase (nothing to install)

Vercel runs the app, Supabase holds the database and photos, and you set everything up in their dashboards. Background jobs run inside Vercel's functions, Vercel Cron runs the schedules, and each production deploy updates the database itself. It can start in demo mode, with mock providers, before you have any AI keys.

Follow [docs/deploy-vercel-supabase.md](docs/deploy-vercel-supabase.md). After deploying, `/api/health` shows whether everything is in place.

## Quick start on your computer (optional; Git Bash on Windows, or any bash)

You need Node 22.12+ (Vercel uses 24.x), Docker Desktop (for Postgres), and Git Bash.

```bash
npm install -g pnpm@10.28.0
```

```bash
pnpm install
```

```bash
docker compose up -d
```

```bash
cp .env.example .env
```

```bash
pnpm db:setup
```

```bash
pnpm dev
```

Open http://localhost:3000. `pnpm dev` runs the web app and the job worker together.

To sign in:

1. Enter any email address. In development, sign-in emails land in the [dev mailbox](http://localhost:3000/dev/mailbox) instead of being sent.
2. Open the link there.
3. For the selfie check, allow the camera, or choose any photo of a face.
4. To get admin access, put your email in `ADMIN_EMAILS` in `.env`, then run `pnpm db:seed`.

## Commands

| Command | What it does |
|---|---|
| `pnpm dev` | Web app on :3000 plus the worker |
| `pnpm db:setup` | Apply database migrations and seed presets and credit packs |
| `pnpm db:reset` | Drop and recreate the dev database (refuses in production) |
| `pnpm deploy:prepare` | What Vercel runs before each build: check the settings, migrate and seed (production only), create the storage bucket |
| `pnpm test` | Unit and integration tests (needs the `app_test` database from docker compose) |
| `pnpm test:e2e` | Browser tests of the whole journey on an emulated phone (run `pnpm --filter @app/web exec playwright install chromium` once) |
| `pnpm typecheck` | TypeScript across all packages |
| `pnpm lint` | Biome lint and format check |
| `pnpm build` | Production build of the web app |
| `pnpm bakeoff <command>` | Phase 0 tooling; see [docs/bakeoff.md](docs/bakeoff.md) |

If your Postgres volume existed before the test databases were added, create them once:

```bash
docker compose exec postgres psql -U app -c "CREATE DATABASE app_test" -c "CREATE DATABASE app_e2e"
```

## Layout

```
apps/web          Next.js app: every screen in the spec, API routes, admin
apps/worker       Job worker (pg-boss) for local and server hosting: generation, cutouts, deletions, retention, takedown alerts.
                  On Vercel the web app runs these itself (JOB_RUNNER=inline) and Vercel Cron runs the schedules.
packages/core     Everything shared: schema, pipeline, drivers, checks, labels, credits, takedowns
tools/bakeoff     Phase 0 CLI (import volunteers, plan, run, rate, report, red team)
services/cutout   Optional Python BiRefNet service for background removal
docs/             Spec review, architecture, bake-off guide, launch checklist
```

## Turning on real providers

Each line in `.env` switches one service from its mock to the real thing:

| Service | Settings |
|---|---|
| Image model | `PRIMARY_MODEL` (see `pnpm bakeoff models`) plus that provider's key, e.g. `GEMINI_API_KEY`. Check a model with `pnpm bakeoff smoke --model <key>`. |
| Face checks and liveness | `FACE_DRIVER=rekognition`, `LIVENESS_DRIVER=rekognition`, AWS credentials, `LIVENESS_IDENTITY_POOL_ID` |
| Scene writer and quality judge | `LLM_DRIVER=claude`, `ANTHROPIC_API_KEY` |
| Cutouts | `CUTOUT_DRIVER=fal` with `FAL_KEY`, or `CUTOUT_DRIVER=http` with [services/cutout](services/cutout/README.md) |
| Payments | `PAYMENTS_DRIVER=stripe`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (webhook: `/api/webhooks/stripe`) |
| Email | `EMAIL_DRIVER=resend`, `RESEND_API_KEY`, `EMAIL_FROM` |
| Storage | `STORAGE_DRIVER=supabase` with `SUPABASE_URL` and `SUPABASE_SECRET_KEY`, or `STORAGE_DRIVER=s3` with `S3_BUCKET` (and `S3_ENDPOINT` for R2 or MinIO) |
| Content Credentials | `C2PA_CERT_PEM` and `C2PA_KEY_PEM`, or `C2PA_CERT_FILE` and `C2PA_KEY_FILE` (a certificate from a CA on the C2PA trust list) |

In production (`NODE_ENV=production`) the app refuses to start with any mock driver or default secret, and on Vercel the build stops with a list of anything missing. The exception is demo mode (`ALLOW_MOCK_DRIVERS_IN_PRODUCTION=true`), which allows only an all-mock setup. [docs/launch-checklist.md](docs/launch-checklist.md) lists everything else to do before launch: the AWS AI opt-out, legal review, backups and more.

## What has and hasn't been verified

- **Verified, with mock providers:**
  - The full journey, in browser tests.
  - Pipeline logic: likeness, clone, celebrity, minor, moderation policy, second batch, partial results and refunds.
  - Credits under concurrency, and payment idempotency.
  - C2PA signing and validation, with the same library as the open-source c2patool.
  - Takedown matching from a screenshot, retention sweeps, and account deletion.
  - The request and response shapes of every model driver, against the providers' docs.
  - The production build.
  - The Vercel job mode:
    - the browser journey with jobs run inside the web app and no worker
    - recovery of a job whose run died, in a production build
    - the cron routes' secret check
    - the Supabase Storage driver, against a stand-in for its API
- **Not yet verified:**
  - Live calls to any image model, Rekognition, Claude, Stripe, Resend, the BiRefNet service, Amplify liveness or TrustMark. Each needs a key or infrastructure. Start with `pnpm bakeoff smoke` and a short bake-off screen.
  - A deployment on Vercel itself, and a real Supabase project. `/api/health` checks the basics after the first deploy.
