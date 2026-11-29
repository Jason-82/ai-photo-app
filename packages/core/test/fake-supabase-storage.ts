/**
 * An in-memory stand-in for the parts of Supabase's Storage REST API the
 * driver uses, following its documented behavior: list() returns one folder
 * level (folders have id null), `search` filters names by prefix, signed URLs
 * are relative paths with a token. It checks request shapes, not Supabase.
 */
type Obj = { data: Buffer; contentType: string; id: string };

export function fakeSupabaseStorage(base = "https://project.supabase.co") {
  const buckets = new Map<string, { id: string; public: boolean }>();
  const objects = new Map<string, Obj>(); // "bucket/path" -> object
  const calls: { method: string; path: string; headers: Record<string, string> }[] = [];

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const notFound = (what: string) => json({ statusCode: "404", error: "not_found", message: `${what} not found` }, 404);

  const fetchImpl = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (!url.href.startsWith(`${base}/storage/v1/`)) throw new Error(`Unexpected URL ${url.href}`);
    const path = decodeURIComponent(url.pathname.replace(/^\/storage\/v1\//, ""));
    const method = (init.method ?? "GET").toUpperCase();
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    calls.push({ method, path, headers });
    if (!headers.authorization?.startsWith("Bearer ") || !headers.apikey) return json({ message: "no auth" }, 401);
    const body = async () => (init.body ? JSON.parse(String(init.body)) : {});

    const match = (want: string, re: RegExp) => (method === want ? path.match(re) : null);
    let m: RegExpMatchArray | null;
    m = match("GET", /^bucket\/([^/]+)$/);
    if (m) {
      const b = buckets.get(m[1]!);
      return b ? json({ ...b, name: b.id }) : json({ statusCode: "404", error: "Bucket not found", message: "Bucket not found" }, 400);
    }
    if (method === "POST" && path === "bucket") {
      const b = await body();
      if (buckets.has(b.id)) return json({ statusCode: "409", error: "Duplicate", message: "The resource already exists" }, 400);
      buckets.set(b.id, { id: b.id, public: Boolean(b.public) });
      return json({ name: b.id });
    }
    m = match("POST", /^object\/list\/([^/]+)$/);
    if (m) {
      const bucket = m[1]!;
      const { prefix = "", limit = 100, offset = 0, search = "" } = await body();
      const folder = prefix ? `${prefix.replace(/\/$/, "")}/` : "";
      const entries = new Map<string, { name: string; id: string | null }>();
      for (const [key, o] of objects) {
        if (!key.startsWith(`${bucket}/${folder}`)) continue;
        const rest = key.slice(bucket.length + 1 + folder.length);
        const [first, ...deeper] = rest.split("/");
        if (!first!.toLowerCase().startsWith(String(search).toLowerCase())) continue;
        entries.set(first!, deeper.length ? { name: first!, id: null } : { name: first!, id: o.id });
      }
      const sorted = [...entries.values()].sort((a, b) => a.name.localeCompare(b.name));
      return json(sorted.slice(offset, offset + limit).map((e) => ({ ...e, metadata: e.id ? {} : null })));
    }
    m = match("POST", /^object\/sign\/(.+)$/);
    if (m) {
      const key = m[1]!;
      if (!objects.has(key)) return notFound("Object");
      const { expiresIn } = await body();
      return json({ signedURL: `/object/sign/${key}?token=fake-${expiresIn}` });
    }
    m = match("GET", /^object\/info\/(.+)$/);
    if (m) {
      const o = objects.get(m[1]!);
      return o ? json({ id: o.id, name: m[1], content_type: o.contentType }) : notFound("Object");
    }
    m = match("DELETE", /^object\/([^/]+)$/);
    if (m) {
      const { prefixes } = await body();
      const bucket = m[1]!;
      const gone = (prefixes as string[]).filter((p) => objects.delete(`${bucket}/${p}`));
      return json(gone.map((name) => ({ name })));
    }
    m = match("POST", /^object\/(.+)$/);
    if (m) {
      const key = m[1]!;
      if (objects.has(key) && headers["x-upsert"] !== "true")
        return json({ statusCode: "409", message: "The resource already exists" }, 400);
      const data = Buffer.from(init.body as Uint8Array);
      objects.set(key, { data, contentType: headers["content-type"] ?? "", id: crypto.randomUUID() });
      return json({ Key: key, Id: objects.get(key)!.id });
    }
    m = match("GET", /^object\/(.+)$/);
    if (m) {
      const o = objects.get(m[1]!);
      return o ? new Response(new Uint8Array(o.data), { headers: { "content-type": o.contentType } }) : notFound("Object");
    }
    throw new Error(`Fake Supabase Storage: unhandled ${method} ${path}`);
  };

  return { fetch: fetchImpl as typeof fetch, buckets, objects, calls };
}
