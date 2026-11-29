import { createClient } from "@supabase/supabase-js";
import { env } from "../env";
import type { SignedUrlOptions, Storage } from "./index";

type Bucket = ReturnType<ReturnType<typeof createClient>["storage"]["from"]>;

/** Objects per list or delete call. */
const PAGE = 1000;

/**
 * Supabase Storage, in one private bucket (SUPABASE_STORAGE_BUCKET). The
 * server uses a secret key, which bypasses Storage's row level security, so
 * no policies are needed and nothing is reachable without a signed URL.
 * The bucket is created as private by the deploy step (ensureBucket).
 */
export class SupabaseStorage implements Storage {
  private readonly bucket: Bucket;
  private readonly client: ReturnType<typeof createClient>;
  readonly bucketName: string;

  /** `fetch` is for tests (a fake Storage API). */
  constructor(opts: { fetch?: typeof fetch } = {}) {
    const e = env();
    if (!e.SUPABASE_URL || !e.SUPABASE_SECRET_KEY)
      throw new Error("SUPABASE_URL and SUPABASE_SECRET_KEY are required for STORAGE_DRIVER=supabase");
    this.client = createClient(e.SUPABASE_URL, e.SUPABASE_SECRET_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      ...(opts.fetch ? { global: { fetch: opts.fetch } } : {}),
    });
    this.bucketName = e.SUPABASE_STORAGE_BUCKET;
    this.bucket = this.client.storage.from(this.bucketName);
  }

  async put(key: string, data: Buffer, contentType: string): Promise<void> {
    // A short cache lifetime: Supabase's CDN also drops cached copies when an object is deleted.
    const { error } = await this.bucket.upload(key, data, { contentType, upsert: true, cacheControl: "600" });
    if (error) throw new Error(`Storage upload failed for ${key}: ${error.message}`);
  }

  async get(key: string): Promise<Buffer> {
    const { data, error } = await this.bucket.download(key);
    if (error || !data) throw new Error(`Storage download failed for ${key}: ${error?.message ?? "empty body"}`);
    return Buffer.from(await data.arrayBuffer());
  }

  async exists(key: string): Promise<boolean> {
    const { data } = await this.bucket.exists(key);
    return data;
  }

  async delete(key: string): Promise<void> {
    const { error } = await this.bucket.remove([key]);
    if (error) throw new Error(`Storage delete failed for ${key}: ${error.message}`);
  }

  /**
   * Supabase lists one folder level at a time, so walk the tree. A prefix
   * ending in "/" is a folder; otherwise it also matches names in its folder
   * that start with its last part (e.g. "liveness-mock/mock-123").
   */
  async deletePrefix(prefix: string): Promise<number> {
    const slash = prefix.lastIndexOf("/");
    const folder = slash >= 0 ? prefix.slice(0, slash) : "";
    const namePrefix = prefix.slice(slash + 1);
    const files = await this.collect(folder, namePrefix);
    for (let i = 0; i < files.length; i += PAGE) {
      const { error } = await this.bucket.remove(files.slice(i, i + PAGE));
      if (error) throw new Error(`Storage delete failed under ${prefix}: ${error.message}`);
    }
    return files.length;
  }

  /** Every object path under `folder` whose first level name starts with `namePrefix`. */
  private async collect(folder: string, namePrefix = ""): Promise<string[]> {
    const out: string[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const { data, error } = await this.bucket.list(folder, {
        limit: PAGE,
        offset,
        sortBy: { column: "name", order: "asc" },
        ...(namePrefix ? { search: namePrefix } : {}),
      });
      if (error) throw new Error(`Storage list failed for ${folder || "/"}: ${error.message}`);
      for (const item of data ?? []) {
        if (namePrefix && !item.name.startsWith(namePrefix)) continue;
        const path = folder ? `${folder}/${item.name}` : item.name;
        // Folders come back with no id.
        if (item.id === null) out.push(...(await this.collect(path)));
        else out.push(path);
      }
      if (!data || data.length < PAGE) return out;
    }
  }

  async signedUrl(key: string, opts: SignedUrlOptions = {}): Promise<string> {
    const { data, error } = await this.bucket.createSignedUrl(key, opts.expiresInSeconds ?? env().SIGNED_URL_TTL_SECONDS, {
      download: opts.downloadName ? opts.downloadName.replace(/["\\/]/g, "") : undefined,
    });
    if (error || !data) throw new Error(`Couldn't sign a link for ${key}: ${error?.message ?? "no URL"}`);
    return data.signedUrl;
  }

  /** Create the private bucket if it doesn't exist yet. Run by the deploy step. */
  async ensureBucket(): Promise<"created" | "exists"> {
    const got = await this.client.storage.getBucket(this.bucketName);
    if (got.data) {
      if (got.data.public)
        throw new Error(`Storage bucket "${this.bucketName}" is public. Make it private in Supabase (Storage, bucket settings).`);
      return "exists";
    }
    const { error } = await this.client.storage.createBucket(this.bucketName, { public: false, fileSizeLimit: "50MB" });
    if (error && !/already exists/i.test(error.message))
      throw new Error(`Couldn't create storage bucket "${this.bucketName}": ${error.message}`);
    return "created";
  }
}
