import { env } from "../env";
import { MockFaceService, MockLivenessService } from "./mock";
import { RekognitionFaceService, RekognitionLivenessService } from "./rekognition";
import type { FaceService, LivenessService } from "./types";

let face: FaceService | undefined;
let liveness: LivenessService | undefined;

export function getFaceService(): FaceService {
  face ??= env().FACE_DRIVER === "rekognition" ? new RekognitionFaceService() : new MockFaceService();
  return face;
}

export function getLivenessService(): LivenessService {
  liveness ??= env().LIVENESS_DRIVER === "rekognition" ? new RekognitionLivenessService() : new MockLivenessService();
  return liveness;
}

export function setFaceServiceForTests(s: FaceService | undefined): void {
  face = s;
}

export { MockLivenessService };
export type { FaceService, LivenessService };
