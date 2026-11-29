"""BiRefNet background-removal service (the spec's "cutout worker").

POST /cutout with raw image bytes (JPEG or PNG) in the body. Returns an RGBA
PNG the same size as the input, where alpha is the salient subject. The app
crops to the verified user before calling this, because BiRefNet segments the
most salient subject, not a chosen person.

Runs on a CUDA GPU when one is available, otherwise on CPU (slow: seconds per
image). The model is MIT-licensed: https://huggingface.co/ZhengPeng7/BiRefNet
"""

import io
import os

import torch
from fastapi import FastAPI, HTTPException, Request, Response
from PIL import Image
from torchvision import transforms
from transformers import AutoModelForImageSegmentation

MODEL_ID = os.environ.get("BIREFNET_MODEL", "ZhengPeng7/BiRefNet")
SIZE = int(os.environ.get("BIREFNET_SIZE", "1024"))
MAX_BYTES = 20 * 1024 * 1024

device = "cuda" if torch.cuda.is_available() else "cpu"
torch.set_float32_matmul_precision("high")
model = AutoModelForImageSegmentation.from_pretrained(MODEL_ID, trust_remote_code=True)
model.to(device).eval()
if device == "cuda":
    model.half()

to_tensor = transforms.Compose(
    [
        transforms.Resize((SIZE, SIZE)),
        transforms.ToTensor(),
        transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
    ]
)

app = FastAPI(title="cutout")


@app.get("/healthz")
def healthz():
    return {"ok": True, "device": device, "model": MODEL_ID}


@app.post("/cutout")
async def cutout(request: Request) -> Response:
    data = await request.body()
    if not data or len(data) > MAX_BYTES:
        raise HTTPException(status_code=400, detail="Send the image bytes in the body (max 20 MB).")
    try:
        image = Image.open(io.BytesIO(data)).convert("RGB")
    except Exception as exc:
        raise HTTPException(status_code=400, detail="That isn't an image.") from exc

    batch = to_tensor(image).unsqueeze(0).to(device)
    if device == "cuda":
        batch = batch.half()
    with torch.no_grad():
        prediction = model(batch)[-1].sigmoid().cpu()[0].squeeze().float()
    mask = transforms.ToPILImage()(prediction).resize(image.size, Image.BILINEAR)
    image.putalpha(mask)

    out = io.BytesIO()
    image.save(out, format="PNG")
    return Response(content=out.getvalue(), media_type="image/png")
