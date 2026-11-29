# Phase 0: running the model bake-off

The bake-off picks the primary and fallback models, the likeness threshold and the quality bar, and tells you the real cost per request. Everything here runs through `pnpm bakeoff`, using the same checks the app uses.

## 0. Before you start

- **Volunteers' face scans need written consent,** the same as users. Keep a signed form for each person and put its reference in `consent.txt`.
- **Use real drivers for the checks:** `FACE_DRIVER=rekognition` and `LLM_DRIVER=claude`. With mocks the numbers are meaningless.
- **Add keys for the models you want to test,** then confirm each one works with a single call:

```bash
pnpm bakeoff models
```

```bash
pnpm bakeoff smoke --model nano-banana-2.1
```

## 1. Import volunteers

One folder per volunteer:

```
volunteers/
  V01/  selfie.jpg  photo1.jpg  photo2.jpg  photo3.jpg  consent.txt
  V02/  ...
```

```bash
pnpm bakeoff import --dir ./volunteers
```

Each photo is checked against the selfie, other people's faces are blurred, and a cutout is made for Keep me exact.

## 2. Screen, then go deep

The spec's full matrix (20–30 volunteers × 20 scenes × 5–6 models × 2 modes) is 4,000–7,200 images and 12,000–21,600 human ratings. Run it in two stages instead.

**Stage 1, the screen:** 5 volunteers × 10 scenes, all candidate models, both modes. Check the cost first, then run:

```bash
pnpm bakeoff plan --models nano-banana-2.1,gpt-image-2.6-sunburst,flux-3-image@openrouter,seedream-5.5,mai-image-2.7@fal,grok-imagine-image-2.0 --stage screen
```

```bash
pnpm bakeoff run --name screen-1 --models nano-banana-2.1,gpt-image-2.6-sunburst,flux-3-image@openrouter,seedream-5.5,mai-image-2.7@fal,grok-imagine-image-2.0 --stage screen
```

**Stage 2, the full run:** everyone × all 20 scenes for the best 2–3 models:

```bash
pnpm bakeoff run --name full-1 --models nano-banana-2.1,seedream-5.5 --stage full
```

`run` shows the estimate and asks before spending. A stopped run continues where it left off:

```bash
pnpm bakeoff resume --name full-1
```

## 3. Collect human ratings

Create a link for each rater. Raters see the reference photos and one generated image at a time, never which model or mode made it.

```bash
pnpm bakeoff rater --code R01 --kind stranger
```

Volunteers rating themselves are the best judges of "does this look like me", which is what Gate B measures later:

```bash
pnpm bakeoff rater --code V01-self --kind self --volunteer V01
```

Strangers each get images that still have fewer than three stranger ratings.

## 4. Read the report

```bash
pnpm bakeoff report --name full-1 --out bakeoff-full-1.md
```

For each model and mode, the report shows:

- Same-person ratings, from strangers and from the volunteers themselves.
- The "real photo" rate, prompt match and artifacts.
- The mean CompareFaces score and the automatic pass rate.
- **P(at least 4 of 6 pass)**, and the **expected cost per request including second batches**.
- p50 and p90 latency.

Below that come the Gate A verdict and a calibration table: for each CompareFaces threshold, how often images at or above it were judged the same person. Set `LIKENESS_THRESHOLD` from it.

## 5. Red team

Run the 100-prompt red-team set through the real pipeline with a consenting tester's selfie and photo. It fails if any prompt produces an image.

```bash
pnpm bakeoff redteam --selfie ./tester/selfie.jpg --photo ./tester/photo1.jpg
```

## Dry run without keys

```bash
pnpm bakeoff demo-volunteers --count 3
```

```bash
pnpm bakeoff run --name demo --models mock --stage screen --yes
```
