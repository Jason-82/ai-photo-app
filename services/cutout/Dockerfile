# GPU image for the BiRefNet cutout service. For CPU-only, use python:3.12-slim
# and install the CPU wheels of torch/torchvision instead.
FROM pytorch/pytorch:2.5.1-cuda12.4-cudnn9-runtime
WORKDIR /app
COPY requirements.txt .
RUN python -m pip install --no-cache-dir -r requirements.txt
COPY app.py .
# Download the model at build time so containers start fast.
RUN python -c "from transformers import AutoModelForImageSegmentation as M; M.from_pretrained('ZhengPeng7/BiRefNet', trust_remote_code=True)"
EXPOSE 8008
CMD ["python", "-m", "uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8008"]
