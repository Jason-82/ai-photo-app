import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { env, rootPath } from "../env";
import type { SignedUrlOptions, Storage } from "./index";

const MAGIC = Buffer.from("ELSW1");

/**
 * Development storage on the local disk. Objects are encrypted at rest with
 * AES-256-GCM (mirroring S3/KMS encryption in production) and served only
 * through HMAC-signed, expiring URLs handled by the web app's /api/files route.
 */
export class LocalStorage implements Storage {
  private readonly dir = rootPath(env().STORAGE_LOCAL_DIR);
  private readonly encKey = createHash("sha256").update(`enc:${env().STORAGE_SECRET}`).digest();

  private file(key: string): string {
    const safe = path.normalize(key).replace(/^(\.\.(\/|\\|$))+/, "");
    if (safe.startsWith("..") || path.isAbsolute(safe)) throw new Error(`Invalid storage key: ${key}`);
    return path.join(this.dir, safe);
  }

  async put(key: string, data: Buffer, contentType: string): Promise<void> {
    const file = this.file(key);
    await mkdir(path.dirname(file), { recursive: true });
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.encKey, iv);
    const header = Buffer.from(JSON.stringify({ contentType }));
    const body = Buffer.concat([cipher.update(data), cipher.final()]);
    const len = Buffer.alloc(2);
    len.writeUInt16BE(header.length);
    await writeFile(file, Buffer.concat([MAGIC, iv, cipher.getAuthTag(), len, header, body]));
  }

  async get(key: string): Promise<Buffer> {
    return (await this.read(key)).data;
  }

  async read(key: string): Promise<{ data: Buffer; contentType: string }> {
    const raw = await readFile(this.file(key));
    if (!raw.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error(`Unrecognized object format for ${key}`);
    const ivStart = MAGIC.length;
    const tagStart = ivStart + 12;
    const lenStart = tagStart + 16;
    const headerStart = lenStart + 2;
    const iv = raw.subarray(ivStart, tagStart);
    const tag = raw.subarray(tagStart, lenStart);
    const bodyStart = headerStart + raw.readUInt16BE(lenStart);
    const header = JSON.parse(raw.subarray(headerStart, bodyStart).toString()) as { contentType: string };
    const o = bodyStart;
    const decipher = createDecipheriv("aes-256-gcm", this.encKey, iv);
    decipher.setAuthTag(tag);
    const data = Buffer.concat([decipher.update(raw.subarray(o)), decipher.final()]);
    return { data, contentType: header.contentType };
  }

  async exists(key: string): Promise<boolean> {
    try {
      await stat(this.file(key));
      return true;
    } catch {
      return false;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.file(key), { force: true });
  }

  async deletePrefix(prefix: string): Promise<number> {
    const base = this.file(prefix);
    let count = 0;
    const walk = async (p: string): Promise<void> => {
      let entries: import("node:fs").Dirent[];
      try {
        entries = await readdir(p, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const child = path.join(p, e.name);
        if (e.isDirectory()) await walk(child);
        else count++;
      }
    };
    // A prefix may name a directory ("users/abc/") or a file-name prefix.
    if (prefix.endsWith("/")) {
      await walk(base);
      await rm(base, { recursive: true, force: true });
      return count;
    }
    const dir = path.dirname(base);
    const stem = path.basename(base);
    let entries: import("node:fs").Dirent[] = [];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return 0;
    }
    for (const e of entries) {
      if (!e.name.startsWith(stem)) continue;
      const child = path.join(dir, e.name);
      if (e.isDirectory()) await walk(child);
      else count++;
      await rm(child, { recursive: true, force: true });
    }
    return count;
  }

  async signedUrl(key: string, opts: SignedUrlOptions = {}): Promise<string> {
    const exp = Math.floor(Date.now() / 1000) + (opts.expiresInSeconds ?? env().SIGNED_URL_TTL_SECONDS);
    const dl = opts.downloadName ?? "";
    const sig = signLocalUrl(key, exp, dl);
    const params = new URLSearchParams({ exp: String(exp), sig });
    if (dl) params.set("dl", dl);
    const encoded = key.split("/").map(encodeURIComponent).join("/");
    return `${env().APP_URL}/api/files/${encoded}?${params.toString()}`;
  }
}

export function signLocalUrl(key: string, exp: number, dl: string): string {
  return createHmac("sha256", env().STORAGE_SECRET).update(`${key}\n${exp}\n${dl}`).digest("base64url");
}

export function verifyLocalUrl(key: string, exp: number, dl: string, sig: string): boolean {
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  const expected = Buffer.from(signLocalUrl(key, exp, dl));
  const given = Buffer.from(sig);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
