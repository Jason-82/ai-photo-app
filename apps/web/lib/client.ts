"use client";

export class ClientApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Hosts cap request bodies (Vercel: 4.5 MB, rejected before the app sees
 * them), so uploads aim below this.
 */
export const UPLOAD_TARGET_BYTES = 4 * 1024 * 1024;

const TOO_LARGE = "That photo is too large to upload. Try a smaller one, or a screenshot of it.";
const CANT_READ = "This browser can't read that photo (often an iPhone HEIC file). Save it as a JPEG, or take a screenshot of it.";

/** Parse a JSON API response; a host's own error pages (not JSON) become a readable error. */
export async function readJson<T = unknown>(res: Response): Promise<T> {
  const text = await res.text();
  try {
    return (text ? JSON.parse(text) : null) as T;
  } catch {
    if (res.status === 413) throw new ClientApiError(413, "too_large", TOO_LARGE);
    throw new ClientApiError(res.status, "error", `Request failed (${res.status}). Please try again.`);
  }
}

/** fetch wrapper for the app's JSON API; throws with the server's user-facing message. */
export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown; form?: FormData } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? (init.body || init.form ? "POST" : "GET"),
    headers: init.form ? undefined : init.body !== undefined ? { "content-type": "application/json" } : undefined,
    body: init.form ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
    credentials: "same-origin",
  });
  const data = await readJson<{ error?: { code?: string; message?: string } } | null>(res);
  if (!res.ok) {
    const err = data?.error ?? {};
    throw new ClientApiError(res.status, err.code ?? "error", err.message ?? `Request failed (${res.status})`);
  }
  return data as T;
}

function encodeJpeg(bitmap: ImageBitmap, maxEdge: number, quality: number): Promise<Blob> {
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode failed"))), "image/jpeg", quality),
  );
}

/**
 * Downscale a photo in the browser before upload: faster on mobile data,
 * converts HEIC (where the browser can decode it) to JPEG, drops EXIF
 * location data, and keeps the file under UPLOAD_TARGET_BYTES.
 */
export async function downscaleForUpload(file: File, maxEdge = 2048, quality = 0.9): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    // Formats the browser can't decode go up as they are if they fit; the server converts the ones it can
    // read (JPEG, PNG, WebP, TIFF, AVIF; not HEIC) and explains the rest.
    if (file.size > UPLOAD_TARGET_BYTES) throw new ClientApiError(415, "unreadable", CANT_READ);
    return file;
  }
  try {
    let edge = maxEdge;
    let q = quality;
    let blob = await encodeJpeg(bitmap, edge, q);
    while (blob.size > UPLOAD_TARGET_BYTES && edge > 1024) {
      edge = Math.round(edge * 0.8);
      q = Math.max(0.75, q - 0.05);
      blob = await encodeJpeg(bitmap, edge, q);
    }
    return blob;
  } catch {
    if (file.size > UPLOAD_TARGET_BYTES) throw new ClientApiError(413, "too_large", TOO_LARGE);
    return file;
  } finally {
    bitmap.close();
  }
}
