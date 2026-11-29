import { randomUUID } from "node:crypto";
import type { FaceBox } from "../db/schema";
import { env } from "../env";
import { readMockTruth } from "../images/markers";
import { getStorage } from "../storage";
import type {
  CelebrityHit,
  CompareResult,
  DetectedFace,
  FaceService,
  LivenessResult,
  LivenessService,
  LivenessSession,
  ModerationLabel,
} from "./types";

/** Where the mock scenes put faces: the subject in the middle, companions alongside. */
const SUBJECT_FACE: FaceBox = { left: 0.43, top: 0.3, width: 0.14, height: 0.12 };
function companionFace(i: number): FaceBox {
  const side = i % 2 === 0 ? -1 : 1;
  const step = Math.floor(i / 2) + 1;
  return { left: 0.45 + side * step * 0.14, top: 0.42, width: 0.09, height: 0.08 };
}

/**
 * Offline face service for development and tests. Real photos (no mock cells)
 * contain one face that matches the selfie; mock-generated images report
 * whatever the mock model stamped into them; photos with the "other person"
 * marker don't match.
 */
export class MockFaceService implements FaceService {
  readonly provider = "mock";

  async detectFaces(image: Buffer): Promise<DetectedFace[]> {
    const truth = await readMockTruth(image);
    if (truth === "other_person" || truth === null)
      return [{ box: SUBJECT_FACE, confidence: 99.9, ageLow: 26, ageHigh: 34, sharpness: 80 }];
    const faces: DetectedFace[] = [{ box: SUBJECT_FACE, confidence: 99.9, ageLow: 26, ageHigh: 34, sharpness: 80 }];
    for (let i = 0; i < truth.companions + (truth.extraPerson ? 1 : 0); i++) {
      const minor = truth.minor && i === 0;
      faces.push({ box: companionFace(i), confidence: 98, ageLow: minor ? 7 : 24, ageHigh: minor ? 11 : 33, sharpness: 70 });
    }
    return faces;
  }

  async compareFaces(_source: Buffer, target: Buffer): Promise<CompareResult> {
    const truth = await readMockTruth(target);
    if (truth === "other_person") return { sourceFaceFound: true, faces: [{ box: SUBJECT_FACE, similarity: 14.2 }] };
    if (truth === null) {
      const sim = env().MOCK_UNKNOWN_FACE_MATCHES ? 98.7 : 12;
      return { sourceFaceFound: true, faces: [{ box: SUBJECT_FACE, similarity: sim }] };
    }
    const faces = [{ box: SUBJECT_FACE, similarity: truth.likeness }];
    for (let i = 0; i < truth.companions; i++) faces.push({ box: companionFace(i), similarity: truth.clone && i === 0 ? 88 : 4 + i });
    return { sourceFaceFound: true, faces: faces.sort((a, b) => b.similarity - a.similarity) };
  }

  async moderate(image: Buffer): Promise<ModerationLabel[]> {
    const truth = await readMockTruth(image);
    if (truth && truth !== "other_person" && truth.unsafe) {
      return [{ name: "Explicit Nudity", parent: "Explicit", topLevel: "Explicit", confidence: 97 }];
    }
    return [];
  }

  async recognizeCelebrities(image: Buffer): Promise<CelebrityHit[]> {
    const truth = await readMockTruth(image);
    if (truth && truth !== "other_person" && truth.celebrity && truth.companions > 0) {
      return [{ name: "Mock Famous Person", id: "mock-celeb", box: companionFace(0), confidence: 99 }];
    }
    return [];
  }
}

/**
 * Development stand-in for Rekognition Face Liveness: the browser captures a
 * camera frame and posts it to the session; there is no real liveness check.
 * Never with real users: production refuses LIVENESS_DRIVER=mock, except in an all-mock demo
 * (ALLOW_MOCK_DRIVERS_IN_PRODUCTION with the mock image model).
 * Captures live in private storage so this works across processes.
 */
export class MockLivenessService implements LivenessService {
  readonly provider = "mock";

  private key(sessionId: string, part: "created" | "capture"): string {
    if (!/^mock-[0-9a-f-]{36}$/.test(sessionId)) throw new Error("Invalid liveness session id");
    return `liveness-mock/${sessionId}.${part}`;
  }

  async createSession(): Promise<LivenessSession> {
    const sessionId = `mock-${randomUUID()}`;
    await getStorage().put(this.key(sessionId, "created"), Buffer.from(String(Date.now())), "text/plain");
    return { sessionId, provider: this.provider };
  }

  /** Dev only: attach the captured frame to a session. */
  async attachCapture(sessionId: string, image: Buffer): Promise<void> {
    if (!(await getStorage().exists(this.key(sessionId, "created")))) throw new Error("Unknown or expired liveness session");
    await getStorage().put(this.key(sessionId, "capture"), image, "image/jpeg");
  }

  async getResult(sessionId: string): Promise<LivenessResult> {
    const storage = getStorage();
    if (!(await storage.exists(this.key(sessionId, "created")))) return { status: "EXPIRED", confidence: 0 };
    const created = Number((await storage.get(this.key(sessionId, "created"))).toString());
    if (Date.now() - created > 10 * 60_000) {
      await storage.deletePrefix(`liveness-mock/${sessionId}`);
      return { status: "EXPIRED", confidence: 0 };
    }
    if (!(await storage.exists(this.key(sessionId, "capture")))) return { status: "CREATED", confidence: 0 };
    const image = await storage.get(this.key(sessionId, "capture"));
    await storage.deletePrefix(`liveness-mock/${sessionId}`);
    return { status: "SUCCEEDED", confidence: 99.1, referenceImage: image };
  }
}
