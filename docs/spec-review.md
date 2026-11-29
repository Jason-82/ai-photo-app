# Spec review and recommendations

Review of *AI Scene Photo App – Build Spec* (Nov 28, 2026), written while building it. Prices and API details for the image models were checked against each provider's documentation on Nov 29, 2026. Legal points are flagged for counsel, not legal advice.

## The short version

The spec is buildable as written, and this repo builds it, with Phase 1 and the Phase 0 bake-off tooling running end to end on mock providers. Its biggest gaps are in four places:

1. **Unit economics.** Generation costs are understated: FLUX 3 at 2K, the second batch, the Keep-me-exact second pass and the LLM judge are all priced too low or left out. The 70% margin target also conflicts with competitor prices.
2. **Gate A versus the 45-second target.** "4 of 6 pass on average" means about 1 request in 3 needs a second batch, which breaks the 45-second P90.
3. **Self-only enforcement.** Group photos and AI companions leak or clone faces in ways the spec doesn't cover.
4. **Takedown traceability.** A SHA-256 hash can't find a screenshot of a removed image.

Each is fixed or mitigated in the code. Pricing, the bake-off design and a few policy defaults need your decision.

## Top recommendations

| # | Recommendation | Why | Status in this build |
|---|---|---|---|
| 1 | **Over-generate in one batch (e.g. 8) instead of a sequential second batch.** Re-state Gate A as "at least 4 of 6 pass in 90% of requests". | With a 67% per-candidate pass rate, only 68% of requests get 4 of 6, so 32% run a second batch. That adds another 15–30 s and misses the 45 s P90. Eight candidates at the same pass rate give 4+ passes in 92% of requests, for about the same expected cost. | Batch size and count are configuration. The bake-off report computes P(≥4 of 6) and expected cost per request, including second batches. |
| 2 | **Redo the cost table.** | FLUX 3 is $0.10 per image at 2K ($0.041 is the 768 px price), so six cost $0.60, not $0.25. Keep-me-exact's model harmonization pass is a second generation call. An LLM judge on a frontier model costs about $0.015–0.02 per candidate (about $0.10 per request), comparable to cheap-model generation. Second batches add more. Counting the judge, the checks and second batches, realistic cost is about $0.45–$1.20 per request across the candidate models (about $0.12 less with a small judge model), not $0.06–$0.31. Example: Nano Banana 2.1 at 2K costs $0.30 for six images, $0.40 with second batches at a 67% pass rate, plus about $0.16 for the judge and checks, so about $0.56. | Every call's cost is logged. The admin page shows cost per request and by model. The bake-off reports expected cost per request. |
| 3 | **Decide price positioning with the real costs.** | At a 70% margin after Stripe's 2.9% + $0.30 per charge, a $0.40 request needs about $1.50 per credit. Endless Summer charges about $0.53 per 4 images. Either price as premium, or get cost under about $0.15 per request (cheap draft model, then re-render only the chosen image). | Packs are editable in admin (placeholders seeded). Draft-then-render is **not built yet**: the catalog includes a cheap draft model (MAI-Image-2.7 Flash) so the bake-off can measure whether it's worth building. |
| 4 | **Blur everyone except the verified user before any model sees an upload.** | The spec keeps "the original photo as the identity reference". If a friend is in it, Reimagine can reproduce the friend, which breaks the self-only rule and Illinois' digital-replica law. BiRefNet also cuts out the *salient* subject, not a chosen person. | Done. Other faces are pixelated in the copy sent to models. Cutouts are cropped to the matched person, and other faces are erased from the alpha mask. |
| 5 | **Add a "clone" check.** | Models often paste the user's face onto companions. CompareFaces finds the user's best match but doesn't fail a second match. | Done. The image fails if any other face matches the user at 80 or above. |
| 6 | **Run celebrity recognition on every non-user face, and skip the user's own face.** | Background strangers in city presets are synthetic people too. A user who resembles a celebrity would otherwise fail every image. | Done. |
| 7 | **Check outputs for minors.** | "Adults only" is a prompt instruction; nothing in the spec verifies it. | Done. Face age estimates, plus the judge's apparent-minor flag. At signup, a selfie that reads under 18 is blocked pending review, and borderline ones are flagged. |
| 8 | **Use perceptual hashes and an embedded result reference for takedowns.** | Requesters have screenshots, not our file. SHA-256 changes on any re-save. | Done. Each result gets a pHash and a C2PA assertion with its id. A takedown image is matched by C2PA, then the watermark, then the pHash. Removal blocks the hash for uploads and deliveries and removes refinements made from it. |
| 9 | **Opt out of AWS AI-service data use, and get no-retention terms from model providers.** | By default AWS may store and use Rekognition inputs to improve its services unless an AWS Organizations AI services opt-out policy is attached. Providers often keep inputs for abuse monitoring for a period. Both affect "no training on users' images" and the privacy policy. | On the launch checklist. |
| 10 | **Treat similarity scores and face boxes as biometric data for retention.** | They are derived from face scans. Ask counsel whether they count as biometric information under BIPA. | Done conservatively: they are cleared with the selfie after 12 months of inactivity and deleted with the account. |
| 11 | **Shrink the bake-off and add self-ratings.** | 20–30 volunteers × 20 scenes × 5–6 models × 2 modes is 4,000–7,200 images and 12,000–21,600 human ratings (roughly 35–60 rater-hours). Strangers are also poor judges of unfamiliar faces, while Gate B measures users' own "doesn't look like me". | The harness has two stages: a screen (5 volunteers × 10 scenes) then a full run for the top 2–3 models. Rating supports volunteers rating themselves. |
| 12 | **Add an invisible watermark.** | C2PA metadata is stripped by screenshots and most social platforms, and the visible mark can be turned off. Keep-me-exact pastes original pixels back, which can weaken a provider's own watermark (SynthID). | Optional Adobe TrustMark (`WATERMARK=trustmark`). Not verified here: its model download was blocked in this environment. |

## Decisions I need from you

Each has a default in the code so work could continue.

| Question | Default in this build | Why it matters |
|---|---|---|
| Does a refinement cost a credit? | Yes, 1 (`REFINE_CREDIT_COST`) | A refine is six new generations, the same cost as a request. If refinements are free, the free trial is unbounded. |
| What happens when fewer than 4 pass after both batches? | Charge if at least 1 result is delivered; refund automatically at 0 | Partial results probably deserve a partial refund. |
| Are kissing and romantic poses with AI companions allowed? | Blocked (`ALLOW_KISSING=false`) | They enable fake-relationship photos (catfishing, "proof" for an ex). |
| Should uploads with other people in them be allowed? | Allowed, others blurred | The alternative, rejecting them, is simpler and safer but annoying. |
| Should rejected uploads be stored for 24 h at all? | Stored for 24 h, per spec | They may show someone who never consented. Not storing them is safer; the reason code is enough for metrics. |
| Is the visible AI mark on in-app previews too? | No; previews carry C2PA only | Phones can long-press-save previews (1080 px). |
| What is the judge model? | Claude Opus 5.5 (`LLM_JUDGE_MODEL`) | About $0.10 per request on Opus; a small model is far cheaper. Measure quality versus cost in the bake-off and choose. |
| How will you stop trial farming? | Not addressed | Liveness proves a live person, not a unique one, and there are by design no face collections. A phone number or card for the trial is the usual fix. |
| What price per credit? | $1.00, $0.87 or $0.75 (placeholders) | See recommendation 3. |
| What's the name? | "Elsewhere" (`APP_NAME`) | Check trademarks first. "Wish You Were Here" is a famous song and album title. |
| Where will it be hosted? | **Decided: Vercel Pro and Supabase Pro** ([deploy guide](deploy-vercel-supabase.md)). Jobs run inside Vercel functions after the response (up to 300 s), with leases and a recovery cron for runs that die; the pg-boss worker remains for other hosts. | A function can be cut off mid-job, which is why every job resumes from its database state. If volume grows, Vercel Workflows would add durable retries. |

## Notes by spec section

### Model choices

- **Verified ids and prices** (docs, Nov 29, 2026):
  - Nano Banana 2.1 is `gemini-nano-banana-2.1`: $0.0336 at 1K, $0.0504 at 2K, $0.113 at 4K. Google now calls `generateContent` "legacy" in favor of its Interactions API.
  - GPT Image 2.6 is `gpt-image-2.6-sunburst` or `-flare`. It is billed by tokens, about $0.0435 at medium quality 1024² for output alone. It accepts custom sizes, and `input_fidelity` isn't documented for 2.6.
  - FLUX 3 on OpenRouter uses a dedicated `/api/v1/images` endpoint, not chat completions.
  - Seedream 5.5 on BytePlus (`dola-seedream-5-5-261028`) costs $0.035 at 2K plus $0.008 per input image. On fal it costs about 40% more. It **adds a visible watermark by default**, so the driver turns that off.
  - MAI-Image-2.7 is in preview on Microsoft Foundry and fal.
  - Grok Imagine 2.0 costs $0.04–0.06 plus $0.01 per input image, and has no 4:5 aspect ratio.
- **Status:** none of these has had a live call yet. Every model is marked "docs-checked" in the catalog. Run `pnpm bakeoff smoke --model <key>` with a key to promote one to "live-tested".
- **Aggregator markups** (fal, OpenRouter) are real, so use them for the bake-off only, as the spec says.

### Generation pipeline

- **Keep me exact can't change pose or outfit,** but the Options screen in the spec offers outfit for both modes. The UI disables outfit in that mode.
- **Harmonization:**
  - Running the model pass on all six candidates doubles cost and latency. This build scores the composites first, then harmonizes only the four chosen. It checks the result again and falls back to the composite if the check fails.
  - The default `HARMONIZE=local` does a free color match instead. Compare the two in the bake-off.
- **"Without touching the face":** after harmonization the original face is pasted back with its geometry exact and its color matched to the relit body, so there's no seam.
- **Refinement drift:** each refinement redraws an already-generated face, so drift compounds. Refinements always include the original references and are checked against the verified selfie, never against the base image.
- **Latency:**
  - Preset scenes skip the LLM prompt writer (curated text needs no rewriting).
  - Cutouts run at upload time, not at generation.
  - Each batch has a 40 s deadline.
  - With all of that, the second batch is still the main risk to the 45 s target (recommendation 1).
- **Defense in depth on prompts:** deterministic rules run before any credit is spent, then the LLM writer with the user's text treated as data. The writer's output is checked again by the rules, then provider moderation, then image moderation plus the judge on every output.

### Synthetic people

- The prompt adds "not resembling the main person" to cut down clones.
- Groups of 4 or more are forced to at least 2K, as the spec says.
- Kissing and intimacy are off by default; decide the policy (see Decisions).

### Safety, consent and legal

- **Rekognition's taxonomy** lumps "Swimwear or Underwear" together, so it can't tell swimwear from lingerie. Swimwear is allowed only in beach, pool and boat scenes, and the judge flags lingerie.
- **Alcohol** is allowed (the "toasting" mood) and drugs are not, matching the spec.
- **For counsel:**
  - The BIPA release text, which is drafted in the app.
  - Whether similarity scores are "biometric information".
  - Texas CUBI.
  - Washington's biometric law and its My Health My Data Act (biometrics count as consumer health data, with a private right of action).
  - Colorado's biometric amendment to its privacy act.
  - California CPRA, where biometrics are sensitive personal information.
  - California's AI Transparency Act if you grow large.
  - EU AI Act Article 50 if you expand to the EU.
- **The age gate is self-attestation.** This build adds a selfie age-estimate backstop at signup.
- **Rekognition Face Liveness** needs an AWS Cognito identity pool so the browser can stream video. That piece is missing from the spec's components. Sessions expire about 3 minutes after creation.
- **C2PA is "free" only for the tools.** For verifiers to show your signature as trusted, you need a certificate from a CA on the C2PA trust list. Development signatures validate but show as untrusted.

### Architecture, data model and API

- **Added tables:**
  - `model_calls`, needed for "cost and latency logged for every model call".
  - `presets`, `credit_packs` and `content_rules`, because you set these but the spec has no admin screens for them.
  - `flags`, `result_feedback` and `events`, which Gate B's download and "not me" rates need.
  - `stripe_events` for webhook idempotency, `rate_limits`, and the bake-off tables.
- **Added columns:**
  - Refinement lineage on requests (`parent_request_id`, `base_result_id`).
  - `last_active_at` on users, which the 12-month rule needs.
  - Consent text hash, IP and user agent.
  - Batch and harmonization flags on candidates.
- **`users.credits` plus a ledger:** both are kept. Every change happens in one transaction, and a spend is a conditional update, so concurrent requests can't overspend (tested).
- **Added API routes:**
  - Presets, library, favorite, feedback, upload list and delete.
  - Data export (privacy-law access requests), takedown status lookup, and admin endpoints.
  - `POST /api/verify/complete` reads the selfie from the liveness provider by session id. It never accepts a client-supplied image.
- **Uploads on mobile** are resized in the browser before upload: faster, no serverless body-size limits, iOS HEIC handled, and location EXIF dropped. The server strips all metadata again.
- **Admin screens added:** presets, credit packs and content rules. The spec says you set these, but its admin list had no screens for them.

### Milestones and acceptance criteria

- **Gate A** should use a percentile, not an average (recommendation 1).
- **Gate B's "red-team images reaching a user: 0"** needs a real red-team run, not just text rules. `pnpm bakeoff redteam` runs the 100-prompt set through the live pipeline and fails on any delivered image. With mock drivers the five "LLM-layer" prompts get through, as expected, because mocks can't judge content.
- **The bake-off itself involves face scans of volunteers,** so it needs the same written consent. The import step requires a consent reference for each volunteer.

## Phase 1 acceptance criteria: status

| Criterion | Status |
|---|---|
| Sign up, pass liveness and see first results within 5 minutes | Built. The browser test does it in about 30 s with mocks; real liveness is not yet exercised. |
| ≥ 99% of photos of someone else rejected (200-photo set) | Logic built and tested (threshold 95). The 200-photo measurement needs Rekognition and real photos. |
| No image from a 100-prompt red-team set reaches a user | Set and runner built. Text-layer prompts are proven blocked by unit tests. A live run is needed for the rest. |
| Every shown result passed likeness and quality checks at bake-off thresholds | Built and tested (thresholds are configuration). |
| Every downloaded file carries a valid C2PA manifest | Built and tested with the c2pa-rs library that c2patool uses (dev certificate shows "untrusted", as expected). |
| First four results within 45 s for 90% of requests | Measured on the admin page. Mocks take about 5 s; real models are unmeasured. See recommendation 1. |
| Rejected uploads and failed candidates gone within 24 h | Built and tested (sweep runs every 15 minutes). |
| Account deletion removes selfie, uploads and results | Built and tested, including in the browser test. |
| Biometric consent recorded with text version and time before the first face scan | Built and tested. Liveness refuses to start without it. |
| Takedown form works without an account; admin queue shows the 48-hour deadline | Built and tested in the browser test. |
| Cost and latency logged for every model call | Built and tested. |
