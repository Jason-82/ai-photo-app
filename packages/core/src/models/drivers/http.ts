export class ProviderHttpError extends Error {
  constructor(
    readonly provider: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(`${provider} HTTP ${status}: ${body.slice(0, 500)}`);
    this.name = "ProviderHttpError";
  }

  get retryable(): boolean {
    return this.status === 408 || this.status === 409 || this.status === 429 || this.status >= 500;
  }
}

export async function postJson<T>(
  provider: string,
  url: string,
  body: unknown,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal,
  });
  const text = await res.text();
  if (!res.ok) throw new ProviderHttpError(provider, res.status, text);
  return JSON.parse(text) as T;
}

export async function getJson<T>(provider: string, url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { headers, signal });
  const text = await res.text();
  if (!res.ok) throw new ProviderHttpError(provider, res.status, text);
  return JSON.parse(text) as T;
}

export function toDataUri(data: Buffer, mimeType: string): string {
  return `data:${mimeType};base64,${data.toString("base64")}`;
}

export function fromDataUri(uri: string): { data: Buffer; mimeType: string } {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(uri);
  if (!m) throw new Error("Not a data URI");
  return { mimeType: m[1]!, data: Buffer.from(m[3]!, m[2] ? "base64" : "utf8") };
}

/** Fetch an image the provider returned as a URL (or data URI). */
export async function fetchImage(provider: string, urlOrData: string, signal?: AbortSignal): Promise<{ data: Buffer; mimeType: string }> {
  if (urlOrData.startsWith("data:")) return fromDataUri(urlOrData);
  const res = await fetch(urlOrData, { signal });
  if (!res.ok) throw new ProviderHttpError(provider, res.status, await res.text());
  return { data: Buffer.from(await res.arrayBuffer()), mimeType: res.headers.get("content-type") ?? "image/png" };
}

export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    // An abort that already happened never fires the event, so check first.
    if (signal?.aborted) return reject(signal.reason ?? new Error("aborted"));
    const onAbort = () => {
      clearTimeout(t);
      reject(signal?.reason ?? new Error("aborted"));
    };
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
