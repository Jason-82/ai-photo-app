import type { FaceBox } from "../db/schema";

export type DetectedFace = {
  box: FaceBox;
  confidence: number;
  ageLow?: number;
  ageHigh?: number;
  sharpness?: number;
};

export type FaceMatch = { box: FaceBox; similarity: number };

export type CompareResult = {
  /** False when no face was found in the source (the verified selfie). */
  sourceFaceFound: boolean;
  /** Every face in the target with its similarity to the source, best first. */
  faces: FaceMatch[];
};

export type ModerationLabel = { name: string; parent?: string; topLevel?: string; confidence: number };

export type CelebrityHit = { name: string; id?: string; box: FaceBox; confidence: number };

/**
 * Image analysis used by the upload check and candidate scoring. Images are
 * compared on the fly; no face templates or collections are stored.
 */
export interface FaceService {
  readonly provider: string;
  detectFaces(image: Buffer): Promise<DetectedFace[]>;
  compareFaces(source: Buffer, target: Buffer): Promise<CompareResult>;
  moderate(image: Buffer): Promise<ModerationLabel[]>;
  recognizeCelebrities(image: Buffer): Promise<CelebrityHit[]>;
}

export type LivenessSession = { sessionId: string; provider: string; region?: string };

export type LivenessResult = {
  status: "SUCCEEDED" | "FAILED" | "EXPIRED" | "IN_PROGRESS" | "CREATED";
  confidence: number;
  referenceImage?: Buffer;
};

export interface LivenessService {
  readonly provider: string;
  createSession(): Promise<LivenessSession>;
  getResult(sessionId: string): Promise<LivenessResult>;
}
