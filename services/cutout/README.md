# Cutout service (BiRefNet)

The spec's cutout worker: removes the background around the person for
"Keep me exact". The app calls it with `CUTOUT_DRIVER=http`. You don't need it
for local development (`CUTOUT_DRIVER=mock`), and `CUTOUT_DRIVER=fal` uses a
hosted BiRefNet endpoint instead.

Run it locally (Git Bash on Windows):

```bash
cd services/cutout
python -m venv .venv
source .venv/Scripts/activate
python -m pip install -r requirements.txt
python -m uvicorn app:app --port 8008
```

Then set `CUTOUT_DRIVER=http` and `CUTOUT_HTTP_URL=http://localhost:8008` in
the root `.env`. The first start downloads the model (about 900 MB). Without a
GPU each cutout takes several seconds; with a CUDA GPU, well under a second.

Check it:

```bash
curl -s http://localhost:8008/healthz
```

Not yet tested end to end in this repo's CI (no GPU there); the request and
response format matches what `packages/core/src/cutout` sends and expects.
