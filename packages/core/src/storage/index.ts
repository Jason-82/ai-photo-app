import { env } from "../env";
import { LocalStorage } from "./local";
import { S3Storage } from "./s3";
import { SupabaseStorage } from "./supabase";

export interface SignedUrlOptions {
  expiresInSeconds?: number;
  /** When set, the browser downloads the file with this name instead of displaying it. */
  downloadName?: string;
}

/**
 * Private object storage. Nothing is public: every read goes through an
 * expiring signed URL or through server code.
 */
export interface Storage {
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  /** Deletes every object under a prefix; returns how many were removed. */
  deletePrefix(prefix: string): Promise<number>;
  signedUrl(key: string, opts?: SignedUrlOptions): Promise<string>;
}

let instance: Storage | undefined;

export function getStorage(): Storage {
  if (!instance) {
    const e = env();
    instance = e.STORAGE_DRIVER === "s3" ? new S3Storage() : e.STORAGE_DRIVER === "supabase" ? new SupabaseStorage() : new LocalStorage();
  }
  return instance;
}

export function setStorageForTests(s: Storage | undefined): void {
  instance = s;
}

/** Object key conventions. Per-user prefixes make account deletion a prefix delete. */
export const keys = {
  selfie: (userId: string, verificationId: string) => `users/${userId}/selfies/${verificationId}.jpg`,
  uploadOriginal: (userId: string, uploadId: string) => `users/${userId}/uploads/${uploadId}/original.jpg`,
  uploadReference: (userId: string, uploadId: string) => `users/${userId}/uploads/${uploadId}/reference.jpg`,
  uploadCutout: (userId: string, uploadId: string) => `users/${userId}/uploads/${uploadId}/cutout.png`,
  candidate: (userId: string, requestId: string, candidateId: string) => `users/${userId}/candidates/${requestId}/${candidateId}.png`,
  candidateRaw: (userId: string, requestId: string, candidateId: string, ext: string) =>
    `users/${userId}/candidates/${requestId}/${candidateId}.raw.${ext}`,
  resultPrefix: (userId: string, resultId: string) => `users/${userId}/results/${resultId}/`,
  resultFull: (userId: string, resultId: string) => `users/${userId}/results/${resultId}/full.jpg`,
  resultPreview: (userId: string, resultId: string) => `users/${userId}/results/${resultId}/preview.jpg`,
  /** v2: the mark drawn without fonts. "-plain": made while Content Credentials were off. */
  resultMarked: (userId: string, resultId: string, labeled = true) =>
    `users/${userId}/results/${resultId}/marked-v2${labeled ? "" : "-plain"}.jpg`,
  userPrefix: (userId: string) => `users/${userId}/`,
  uploadPrefix: (userId: string, uploadId: string) => `users/${userId}/uploads/${uploadId}/`,
  candidatePrefix: (userId: string, requestId: string) => `users/${userId}/candidates/${requestId}/`,
  takedownEvidence: (takedownId: string) => `takedowns/${takedownId}/evidence.jpg`,
  bakeoff: (...parts: string[]) => `bakeoff/${parts.join("/")}`,
};
