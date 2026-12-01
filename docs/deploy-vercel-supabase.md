# Deploying on Vercel and Supabase

Vercel runs the app. Supabase holds the database and the photos. Everything happens in the browser: you don't need Node, pnpm or Docker on your computer. Vercel installs and builds the code itself, and the build applies database changes.

Expect about 30 minutes for a first deployment. It can run in **demo mode**, with the built-in mock providers (placeholder images and no AI keys), so you can try the whole app online before you have any provider accounts.

## How it fits together

```
phone ──► Vercel (Next.js: pages, API, background jobs, cron)
             │  database over Supabase's connection pooler (TLS)
             ├────────► Supabase Postgres (accounts, requests, credits, audit log)
             │  files with a secret key; browsers get 10-minute signed links
             ├────────► Supabase Storage (one private bucket: selfies, uploads, results)
             └────────► AI providers (image model, AWS Rekognition, Claude, fal)
```

What's different from running it locally:

- **No worker process.** Locally, `apps/worker` runs the photo pipeline. On Vercel the web app runs each job itself, right after it answers the request (Next.js `after()`, for up to 300 seconds; the pipeline needs 30–150).
  - If a function dies mid-job (a timeout, a crash, a deploy), a cron route restarts the job within about two minutes.
  - The job picks up where it stopped and keeps the versions that already passed.
  - After three interrupted runs the request ends: as partial (and charged) if some photos were finished, otherwise failed with the credit refunded.
- **Vercel Cron runs the schedules** (see `apps/web/vercel.json`):
  - the job recovery every minute
  - the retention sweeps every 15 minutes, which keep the 24-hour deletion promise
  - takedown deadline alerts every hour
- **Photos live in Supabase Storage,** in a private bucket. The deploy step creates the bucket.
- **Each production deploy updates the database first** (migrations, plus the preset scenes and credit packs). If something required is missing, the build stops and lists exactly what to add.

## 0. Create a `main` branch on GitHub

**Why this repository needs it.** When you create a repository yourself, GitHub names its first branch `main`, and Vercel puts whatever is on `main` on your live site. This repository is different: it was empty when Claude first pushed to it, and Claude sessions may only push to their own branch, here `claude/trusting-bohr-wvb1fz`. So that is the only branch, and GitHub made it the default.

Without a `main`, Vercel makes that branch the live one. Every push a Claude session makes would then go straight to your live site and run its database changes, with no chance to look first.

With a `main` you get the usual setup:
- `main` is the live site.
- Claude's branch gets a preview link you can try.
- Changes go live when you merge a pull request into `main`.

To create it:

1. On GitHub, open the repository, then **Branches**, then **New branch**. Name it `main`, with `claude/trusting-bohr-wvb1fz` as the source.
2. Optional but tidy: in **Settings**, then **General**, change the **Default branch** to `main`, so new pull requests aim at it.

Do this before step 4. Vercel picks `main` when you import the repository. If you import first, change it under **Settings**, then **Environments**, then **Production**, then **Branch Tracking**.

## Do I need to connect anything?

No. This guide copies a few values by hand, which is all the app needs.

- **Supabase's Vercel integration** isn't needed (see step 2).
- **The Vercel and Supabase connectors in Claude** are optional.
  - They belong to your Claude account, not one conversation: once connected, any of your Claude conversations or sessions can use them, on all your Vercel and Supabase projects.
  - Claude only uses them when you ask it to in a conversation.
  - Sessions pick up new connectors when they start.
  - They let a Claude session do setup for you, such as setting variables or reading deploy logs. Nothing here requires them.

## 1. Create the Supabase project

1. In the [Supabase dashboard](https://supabase.com/dashboard), choose **New project** in your paid organization.
2. Fill in the project details:
   - **Name:** for example `elsewhere`.
   - **Database password:** use **Generate a password** and save it in your password manager. You need it once, in step 2.
   - **Region:** **East US (North Virginia)**. It can't be changed later, and the app's Vercel functions run in Washington, D.C. (`iad1`), next door.
3. Wait a minute or two for the project to finish setting up.
4. Recommended: in **Project Settings**, open **Database**, then **SSL Configuration**, and turn on **Enforce SSL on incoming connections**. The app always connects over TLS.

You don't need to create any tables or buckets. The first deploy does that. It also turns on row level security for every table and removes Supabase's public API roles' access, because the app talks to Postgres directly and never uses Supabase's Data API.

## 2. Collect three Supabase values

Use the **Connect** button at the top of the project dashboard, and **Project Settings**:

| Setting | Where to find it |
|---|---|
| `DATABASE_URL` | **Connect**, then **Transaction pooler**, the **shared pooler** string. Its host ends in `.pooler.supabase.com` (like `aws-0-us-east-1.pooler.supabase.com`), its port is 6543, and its user is `postgres.<ref>`. Put your database password in place of `[YOUR-PASSWORD]`. |
| `SUPABASE_URL` | **Project Settings**, then **Data API** (or **API**): the project URL, `https://<ref>.supabase.co` |
| `SUPABASE_SECRET_KEY` | **Project Settings**, then **API Keys**: a **secret** key, `sb_secret_...`. This key reads and writes everything, so it only ever goes into Vercel's settings, never into code or chat. |

Use the shared pooler string. Any host like `db.<ref>.supabase.co` is the direct connection or Pro's dedicated pooler, on either port 5432 or 6543. Both are IPv6-only, and Vercel only connects over IPv4. The build checks for this and for a leftover `[YOUR-PASSWORD]`. The exception is if you've bought Supabase's IPv4 add-on: then set `SUPABASE_IPV4_ADDON=true`. Database updates run through the pooler's session mode (the same host on port 5432), which the app switches to by itself.

**About the integrations.**

- **Supabase's Vercel integration** (your organization's **Integrations** page) can sync these values into Vercel. Supabase documents it for preview branches, which needs Supabase Branching (billed per branch-hour). For one production project, copying the three values is simpler.
- If you do use it, the app reads the names it sets (`POSTGRES_URL`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`). Leave `DATABASE_URL`, `SUPABASE_URL` and `SUPABASE_SECRET_KEY` out of the step 4 block: the app's own names win over the integration's. The first build will then fail asking for them. Connect the integration, check that the three variables appear under **Environment Variables** for Production, and redeploy. If they don't appear, copy the values by hand.
- Don't install Supabase from the Vercel Marketplace. That creates a separate Supabase organization billed through Vercel, not your existing subscription.

## 3. Set up sign-in email (Resend)

Sign-in uses email links, and Vercel needs a real email service.

1. Create a [Resend](https://resend.com) account.
2. Go to **API Keys**, then **Create API key**, with sending access. Copy the `re_...` key.
3. For a first test, use `Elsewhere <onboarding@resend.dev>` as the sender. Resend only delivers those to the address you signed up to Resend with, so sign in to the app with that address.
4. Before real users arrive:
   - In Resend, go to **Domains** and add your domain, then add the DNS records it shows you.
   - Once it's verified, change `EMAIL_FROM` to an address on that domain, for example `Elsewhere <hello@yourdomain.com>`.

## 4. Create the Vercel project

1. In Vercel, choose **Add New**, then **Project**, and import `Jason-82/ai-photo-app` from GitHub.
2. Set **Root Directory** to `apps/web`, using **Edit** next to it. Leave the framework (Next.js) and the build and install commands as they are; `apps/web/vercel.json` sets the build command.
3. Open **Environment Variables** and add the variables below.
   - You can paste the whole block into the first **Key** box and Vercel splits it into variables.
   - Leave all environments selected for now; step 7 covers giving previews their own database.
4. Choose **Deploy**.

### Demo mode: try it before you have AI keys

```
ALLOW_MOCK_DRIVERS_IN_PRODUCTION=true
C2PA_DEV_CERTS=true
BETTER_AUTH_SECRET=<a random value, see below>
CRON_SECRET=<another random value>
DATABASE_URL=<transaction pooler URI from step 2>
STORAGE_DRIVER=supabase
SUPABASE_URL=<https://<ref>.supabase.co>
SUPABASE_SECRET_KEY=<sb_secret_... from step 2>
EMAIL_DRIVER=resend
RESEND_API_KEY=<re_... from step 3>
EMAIL_FROM=Elsewhere <onboarding@resend.dev>
ADMIN_EMAILS=<the email you'll sign in with>
ENABLE_EXPERIMENTAL_COREPACK=1
```

To make the two random values, run each of these in Git Bash and paste its output in. A password manager's generator also works: use 40 or more characters, letters and digits only.

```bash
openssl rand -hex 32
```

```bash
openssl rand -hex 32
```

What a few of these do:

- `ALLOW_MOCK_DRIVERS_IN_PRODUCTION=true` uses the mock image model and checks. Images are placeholders, and the checkout hands out free credits. Keep a demo private (step 6).
  - The build log and `/api/health` both say when a deployment is in demo mode.
  - It only allows an all-mock setup. Once you set a real image model, demo mode ends and every production check applies again, so the build lists any mock driver still set. Real selfie and face checks are what stop people making images of someone else.
- `C2PA_DEV_CERTS=true` signs Content Credentials with a throwaway certificate, so files show as "untrusted signer".
- `ENABLE_EXPERIMENTAL_COREPACK=1` makes Vercel use the exact pnpm version in `package.json`.

### Private test mode: real AI, only for you

To see real AI photos before setting up every service, keep the demo variables and add these:

```
PRIVATE_TEST_MODE=true
FAL_KEY=<your fal API key>
PRIMARY_MODEL=nano-banana-2.1@fal
FALLBACK_MODEL=seedream-5.5@fal
CUTOUT_DRIVER=fal
BATCH_DEADLINE_MS=90000
```

- **Who can use it:** only the addresses in `ADMIN_EMAILS` can sign in. Everyone else sees "This app is in private testing."
- **The models:**
  - Nano Banana 2.1 (Google, through fal) has the strongest published evidence for keeping a person's likeness.
  - Seedream 5.5 (ByteDance, through fal) takes over if fal can't reach Google's model.
  - BiRefNet on fal does the background removal for "Keep me exact".
- **Still stand-ins:** the live selfie check, the scene writer and payments, and the face check until you turn it on (next section). Checkout credits are free.
- **Cost:** each request makes 6 images, about $0.38 on your fal account, and up to 12 when the face check holds some back. The last line allows up to 90 seconds for them; remove it later.
- **Privacy:** the app asks fal not to store photos or results and to make nothing public.
- **Other models to try:** set `PRIMARY_MODEL` to `kling-image-4@fal`, `gpt-image-2.6-flare@fal` or `seedream-5.5@fal`, then redeploy.

Upload fresh photos after switching: photos uploaded in demo mode were cut out by the stand-in.

#### Turn on the real face check (Amazon Rekognition)

Without this, private test mode passes every picture, however little it looks like you. The real check scores every picture against your photos and holds back the ones under your pass mark.

0. **Merge the update first.** The face check came in an update that also changes the database. Merge its pull request into `main` and let the production deployment finish: that deployment updates the database. Until then, the update's preview link fails ("column likeness_threshold does not exist"), because previews share the production database without updating it.
1. **Make an AWS user for this app.** Sign in at [console.aws.amazon.com](https://console.aws.amazon.com), type `IAM` in the search bar at the top and open it. In the left menu choose **Users**, then **Create user**.
   - **User name:** something like `elsewhere-face-check`.
   - Leave **Provide user access to the AWS Management Console** unticked: the app only needs a key. Click **Next**.
2. **Give it the face check permission.** On **Set permissions**:
   - Choose **Attach policies directly**.
   - In the search box under **Permissions policies**, type `AmazonRekognitionReadOnlyAccess` and tick it. It's AWS's own policy for reading Rekognition results, comparing and checking faces, and it can't touch anything else in your account.
   - Leave **Set permissions boundary** as it is. Click **Next**, then **Create user**.

   Stricter, optional: instead of that policy, allow only the four calls the app makes. Open the user, then **Permissions**, **Add permissions**, **Create inline policy**, switch the editor to **JSON**, replace what's there with this, click **Next**, name it `face-check`, and click **Create policy**:

   ```json
   {"Version": "2012-10-17", "Statement": [{"Effect": "Allow", "Action": ["rekognition:CompareFaces", "rekognition:DetectFaces", "rekognition:DetectModerationLabels", "rekognition:RecognizeCelebrities"], "Resource": "*"}]}
   ```

   The user from your other project works too if it has these permissions. A separate user per app is safer: you can switch one off without breaking the other. If a permission is ever missing, the first request stops before any picture is paid for, and the admin face check panel says "Amazon Rekognition refused this app's AWS keys"; add the inline policy above.
3. **Make an access key.**
   - Back on **Users**, click the new user's name, then the **Security credentials** tab.
   - Under **Access keys**, click **Create access key**.
   - Choose **Application running outside AWS**. If a checkbox asks you to confirm, tick it. Click **Next**.
   - The description is optional (for example `Vercel`). Click **Create access key**.
   - Copy the **Access key** (it starts with `AKIA`) and the **Secret access key** (click **Show**), or click **Download .csv file**. AWS shows the secret only once.
4. **Add these in Vercel.** Open your project, then **Settings**, then **Environment Variables**. Add each one with **Production** ticked, then **Save**. Turn on **Sensitive** for the secret key. Delete `CANDIDATES_PER_BATCH` if you set it to 4 earlier.

   ```
   FACE_DRIVER=rekognition
   AWS_ACCESS_KEY_ID=<the access key>
   AWS_SECRET_ACCESS_KEY=<the secret access key>
   AWS_REGION=us-east-1
   ```

   If Vercel says `AWS_REGION` is a reserved name, skip it: the app uses us-east-1 anyway.
5. **Redeploy, then upload your photos again.** `/api/health` then shows `"faceChecks": "rekognition"`. Photos uploaded before were checked by the stand-in, which didn't blur other people in them; new uploads get the real check. If AWS refuses the keys, uploads say "Our face check isn't working right now" and requests fail before any image is paid for. The Vercel function logs and the admin face check panel say "Amazon Rekognition refused this app's AWS keys", with what to check.

How it decides:

- **The score.** Each picture is compared with your selfie and with up to three of the photos you picked, each cropped to your face. The best match counts, from 0 to 100. This follows the Face Check Spec from your other project. A photo only counts as a reference if it matches your selfie at least as closely as your pass mark.
- **The pass mark.** Pictures under it are held back, and the app makes up to two rounds of 12 to find 4 that pass. Of the pictures that pass, the 4 shown are picked by face score and realism together. The default is 99. Anyone can choose their own in Settings, from 90 to 99.9; it takes effect once the real face check is on. If too many requests come back with fewer than 4, add `MAX_BATCHES=3` for a third round.
- **Seeing the scores.** As an admin, you'll see "Face check · admins only" under each request. It shows every picture, kept or held back, with its score and the model that made it. To pick a pass mark, find the best-scoring picture that doesn't look like you and set the mark just above it.
- **Cost.** About $0.001 per check: roughly 8 cents for each round of 12 pictures, next to about 78 cents for the images with Nano Banana 2.1. To make fewer, set `CANDIDATES_PER_BATCH` (for example 6).
- **Wrong or missing permissions** are caught before any picture is paid for: the first request on each server sends AWS a blank test image (never your photos) to try each action.
- **Your photos at AWS.** AWS may keep images sent to Rekognition to improve its services unless your account opts out. Opting out takes a few minutes: AWS Organizations, Policies, "AI services opt-out policies".
- **Still a stand-in:** the live selfie check (it needs more AWS setup). Your webcam selfie still counts as one of the references.

#### Optional settings while you test

- **Compare models side by side:** add `COMPARE_MODELS` with 2 or 3 model names, for example `nano-banana-2.1@fal,flux-2-pro@fal,flux-3-image@fal`.
  - Your requests then split their 12 pictures between those models, 4 each, with matching poses, framing and expressions.
  - The admin face check panel shows every picture with its model and face score, plus each model's best score.
  - Only admins' requests are split.
  - Cost per picture, roughly: Nano Banana 2.1 6 to 12 cents; FLUX.2 [pro] 12 to 21 cents depending on how many of your photos it reads; FLUX 3 about 10 cents.
  - `/api/health` lists the models being compared. Remove the setting to go back to `PRIMARY_MODEL` alone.

- `CONTENT_CREDENTIALS=off` leaves Content Credentials out of new pictures. With them on, apps like Instagram and TikTok can label your posts as AI. Pictures made earlier keep theirs, except copies downloaded with the visible mark. It only works with `PRIVATE_TEST_MODE=true`: the consent text and terms promise AI labels, so before a public launch, counsel would need to change those first ([launch checklist](launch-checklist.md#content-credentials)). Nano Banana pictures also carry Google's invisible SynthID watermark, which the app can't remove.
- `HARMONIZE=model` adds a pass for "Keep me exact" that relights you to match the scene, at the cost of one more image each. Keep me exact pastes in your original pixels, pose and lighting, so it works best with a well-lit photo where you aren't holding a phone.
- The visible "AI" mark is off unless someone turns it on in Settings or when downloading.

### Going live: real providers

Choosing and checking the image model takes some command-line work that the deploy itself doesn't need:

- **The work:** the model bake-off, `pnpm bakeoff smoke` for each model, and the live red-team run in [launch-checklist.md](launch-checklist.md#model-providers).
- **Where it runs:** Node and pnpm somewhere, but not necessarily your PC.
  - A Claude Code cloud session like the one that built this has both, plus a local database. It can run the smoke tests and the red-team run once its environment has the provider keys and network access to their APIs.
  - The full bake-off with human raters also needs a deployed copy of the app, because raters use its `/bakeoff/rate` pages.
- **First launch:** you can start with one model without the full bake-off. The smoke test and the red-team run still need to pass first.

Delete `ALLOW_MOCK_DRIVERS_IN_PRODUCTION` and `C2PA_DEV_CERTS`, then add:

| Service | Variables |
|---|---|
| Image model | `PRIMARY_MODEL` (and `FALLBACK_MODEL`), for example `nano-banana-2.1@fal` and `seedream-5.5@fal` with `FAL_KEY` |
| Face checks and liveness (AWS Rekognition) | `FACE_DRIVER=rekognition`, `LIVENESS_DRIVER=rekognition`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION=us-east-1`, `LIVENESS_IDENTITY_POOL_ID` |
| Scene writer and quality judge | `LLM_DRIVER=claude`, `ANTHROPIC_API_KEY` |
| Background removal | `CUTOUT_DRIVER=fal` with the same `FAL_KEY` (the Python service in `services/cutout` needs a GPU host, not Vercel) |
| Payments | `PAYMENTS_DRIVER=stripe`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`; webhook URL `https://<your domain>/api/webhooks/stripe` |
| Content Credentials | `C2PA_CERT_PEM` and `C2PA_KEY_PEM`: the certificate chain and private key from a CA on the C2PA trust list, plus `C2PA_TSA_URL` |

For the certificate variables, paste the PEM text as it is, or base64 it first, which survives any copy and paste. In Git Bash, `base64 -w0` prints a file as one line:

```bash
base64 -w0 signer-chain.pem
```

```bash
base64 -w0 signer-key.pem
```

The AWS keys should belong to an IAM user limited to the permissions in [launch-checklist.md](launch-checklist.md#aws-rekognition-s3).

After changing variables, redeploy: **Deployments**, then the latest one's menu, then **Redeploy**. Running deployments keep the values they were built with.

## 5. Check the deployment

1. Open `https://<your-project>.vercel.app/api/health`. It should say `"ok": true`, with the database and image libraries `"ok"` (and `"demo": true` in demo mode). If not, it lists what's wrong (setting names only, never values).
2. Open the site and sign in with the email from `ADMIN_EMAILS`. The sign-in link arrives by email.
3. Do the selfie check. In demo mode any clear photo of a face passes.
4. Upload a photo and make a scene. The results should appear within a minute.
5. Open **Schedules** in the project sidebar, then the **Cron Jobs** tab. It should list the three schedules, which only run on the production deployment.
   - After a few minutes, use **View Logs** on `/api/cron/recover` to check that it answers 200.
   - Check again after changing Deployment Protection (step 6).

If the build fails, the end of its log says why: a list of missing settings, a database update that couldn't connect (with what to check in `DATABASE_URL`), or the image libraries. Fix it and redeploy.

## 6. Vercel settings worth changing

- **Settings, Functions, Function CPU: Performance** (4 GB, 2 vCPUs). Each request processes six 2K images in parallel, and the default (2 GB, 1 vCPU) is tighter. Redeploy after changing it.
- **Region:** `apps/web/vercel.json` pins functions to `iad1` (Washington, D.C.), next to Supabase's `us-east-1`. If your Supabase project is elsewhere, change `regions` there to the nearest Vercel region.
- **Deployment Protection:**
  - Preview deployments already require a Vercel login. Production is public.
  - For a demo, choose **All Deployments** with Vercel Authentication, so only your team can use it. Free mock credits shouldn't be public.
  - Remove that before launch.
- **Custom domain:** add it under **Settings, Domains**, then make these changes and redeploy:
  - Set `APP_URL` (Production only) to the address that stays in the browser's address bar. Vercel suggests redirecting `yourdomain.com` to `www.yourdomain.com`; in that case use `https://www.yourdomain.com`. Sign-in accepts both forms either way.
  - Update the Google and Apple sign-in redirect URIs, the Stripe webhook, and the Resend sender domain.
- **Fluid compute** is on by default for new projects; leave it on.
- **System environment variables** are exposed by default; leave them on. The app reads `VERCEL_ENV` and the deployment URLs from them.

The Node.js version is pinned to 24.x in `apps/web/package.json`.

## 7. Preview deployments and the database

Every push to a branch other than production gets a preview deployment behind a Vercel login.

- **Migrations:** previews don't run database migrations, so an unmerged branch can never change the production schema. Production deploys do run them. So when an update changes the database (its pull request says so), merge it before trying it: until the production deployment has updated the database, that update's preview link can fail with errors like "column … does not exist".
- **Shared data:** with the variables set for all environments, previews use the production database and storage. That's fine while it's just you. For isolation, do both of these:
  - Create a second Supabase project for previews and set its three values for the **Preview** environment only.
  - Add `MIGRATE_ON_BUILD=true`, also for **Preview** only.
- **Sign-in:** works through email links. Google and Apple sign-in only works on domains registered with them, so use those on production.
- **Cron:** runs only on production.
  - With a shared database, production's recovery cron also restarts stuck preview requests, using production's code.
  - With a separate preview database, they aren't recovered.
- **Image model keys:** a preview without `FAL_KEY` still builds, but it can't make images (production builds stop instead). To try images on preview links, tick **Preview** for `FAL_KEY` too.

## Costs and limits to know

- **Supabase Pro** includes:
  - an 8 GB database (Micro compute)
  - 100 GB of file storage and 250 GB of egress a month
  - daily backups kept for 7 days

  Backups cover the database only: deleted photos can't be restored (which matches the deletion promises).
  - Point-in-time recovery is an add-on, about $100 a month for 7 days.
  - You don't need the IPv4 add-on.
- **Vercel Pro** bills functions in three parts:
  - active CPU, only while code runs
  - provisioned memory, for as long as a request is in flight, including the time spent waiting on AI providers
  - invocations, $0.60 per million

  For example, a 150-second request on a 4 GB instance uses about 0.17 GB-hours of memory, around $0.002 in `iad1`. Fluid compute runs several requests on one instance, so they share that. While a request runs, the phone checks for results every 1.5 seconds, and each check is a short invocation.
- **Connections:** the app keeps up to 5 database connections per function instance. Supabase Micro allows 200 pooled clients. If you scale up a lot, raise the compute size in Supabase or lower `DATABASE_POOL_MAX`.
- **Uploads:** Vercel caps requests at 4.5 MB. Phones shrink photos to under 4 MB before upload, and the app shows a message for anything it can't shrink.

## Legal follow-ups (counsel)

The consent text and the privacy and biometric policies now name Supabase (database and files) and Vercel (hosting) as processors, alongside AWS. The consent version is now `2026-11-draft-2`.

- **Supabase:** publishes a Data Processing Addendum that treats biometric data as sensitive data. You must collect explicit consent first, which the app does.
- **Vercel:** has its own DPA.

Both belong in counsel's review in [launch-checklist.md](launch-checklist.md).

## Troubleshooting

| Symptom | Fix |
|---|---|
| Build stops with "This deployment isn't configured yet" | Add the settings it lists, then redeploy. |
| `/api/health`: database unreachable | Check `DATABASE_URL`: the transaction pooler string (port 6543) with your password filled in. If the password has symbols, URL-encode them (`@` becomes `%40`). |
| `/api/health`: image libraries failed | Check the function logs. A `GLIBCXX_3.4.30 not found` error means `@contentauth/c2pa-node` was upgraded past 0.9.8: newer releases' Linux binaries need a C++ runtime that Vercel doesn't have. Pin it back to 0.9.8 (the build checks this too). Otherwise it's usually an install problem: redeploy without the build cache. |
| No sign-in email | Check Resend's logs. With `onboarding@resend.dev`, mail only goes to your own Resend address. |
| Photos stuck on "making your photos" | The recovery cron restarts them within about two minutes. Check **Logs**, filtered to `/api/cron/recover`, and that `CRON_SECRET` is set. |
| Build fails at "Couldn't update the database" (`ENOTFOUND`, `ENETUNREACH`, `password authentication failed`, `Tenant or user not found`) | Fix `DATABASE_URL`: the shared pooler string from step 2, with your password and the `postgres.<ref>` user. |
| Build fails during migrations with an SQL error | Another deployment may have been migrating at the same moment; redeploy. Otherwise the log shows the SQL error. |

## Still running it locally

Nothing about local development changed: `pnpm dev` with Docker still works, using the worker for jobs. To try the Vercel job mode locally, set `JOB_RUNNER=inline` and start the web app without the worker. The browser tests run both ways:

```bash
pnpm test:e2e
```

```bash
JOB_RUNNER=inline pnpm test:e2e
```

If the job volume grows, Vercel Workflows (generally available) would give jobs durable retries without a separate server. The pipeline already resumes where it stopped, which is what Workflow steps need.
