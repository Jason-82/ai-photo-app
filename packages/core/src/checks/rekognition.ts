import {
  type BoundingBox,
  CompareFacesCommand,
  CreateFaceLivenessSessionCommand,
  DetectFacesCommand,
  DetectModerationLabelsCommand,
  GetFaceLivenessSessionResultsCommand,
  RecognizeCelebritiesCommand,
  RekognitionClient,
} from "@aws-sdk/client-rekognition";
import type { FaceBox } from "../db/schema";
import { env } from "../env";
import { forAnalysis } from "../images/process";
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

const toBox = (b?: BoundingBox): FaceBox => ({
  left: Math.max(0, b?.Left ?? 0),
  top: Math.max(0, b?.Top ?? 0),
  width: b?.Width ?? 0,
  height: b?.Height ?? 0,
});

/**
 * Three tries for throttling and network errors, and a hung call gives up instead of holding the
 * batch. Keys set for the app are passed on their own: Vercel's functions can carry an
 * AWS_SESSION_TOKEN of the platform's, and the SDK would pair it with the app's long-lived key,
 * which AWS then rejects as an invalid security token.
 */
function rekognitionClient(region: string): RekognitionClient {
  const { AWS_ACCESS_KEY_ID: accessKeyId, AWS_SECRET_ACCESS_KEY: secretAccessKey } = env();
  return new RekognitionClient({
    region,
    maxAttempts: 3,
    requestHandler: { requestTimeout: 15_000, connectionTimeout: 5_000, throwOnRequestTimeout: true },
    ...(accessKeyId && secretAccessKey ? { credentials: { accessKeyId, secretAccessKey } } : {}),
  });
}

let client: RekognitionClient | undefined;
function rk(): RekognitionClient {
  client ??= rekognitionClient(env().AWS_REGION);
  return client;
}

/** Wrong, expired or under-permissioned keys: retrying won't help, so say what to fix. */
const ACCESS_ERRORS = new Set([
  "AccessDeniedException",
  "UnrecognizedClientException",
  "InvalidSignatureException",
  "IncompleteSignatureException",
  "MissingAuthenticationTokenException",
  "ExpiredTokenException",
  "InvalidClientTokenId",
  "CredentialsProviderError",
]);

export class RekognitionAccessError extends Error {
  constructor(cause: Error) {
    super(
      `Amazon Rekognition refused this app's AWS keys (${cause.name}). Check AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_REGION, and that the IAM user may call rekognition:CompareFaces, DetectFaces, DetectModerationLabels and RecognizeCelebrities.`,
      { cause },
    );
    this.name = "RekognitionAccessError";
  }
}

function explain(err: unknown): unknown {
  return err instanceof Error && ACCESS_ERRORS.has(err.name) ? new RekognitionAccessError(err) : err;
}

/**
 * Amazon Rekognition. Before going live, attach an AWS Organizations AI
 * services opt-out policy so AWS does not store or use these images to
 * improve its services (see docs/spec-review.md).
 */
export class RekognitionFaceService implements FaceService {
  readonly provider = "rekognition";

  async detectFaces(image: Buffer): Promise<DetectedFace[]> {
    const res = await rk()
      .send(new DetectFacesCommand({ Image: { Bytes: await forAnalysis(image) }, Attributes: ["DEFAULT", "AGE_RANGE"] }))
      .catch((err) => {
        throw explain(err);
      });
    return (res.FaceDetails ?? []).map((f) => ({
      box: toBox(f.BoundingBox),
      confidence: f.Confidence ?? 0,
      ageLow: f.AgeRange?.Low,
      ageHigh: f.AgeRange?.High,
      sharpness: f.Quality?.Sharpness,
    }));
  }

  async compareFaces(source: Buffer, target: Buffer): Promise<CompareResult> {
    try {
      const res = await rk().send(
        new CompareFacesCommand({
          SourceImage: { Bytes: await forAnalysis(source) },
          TargetImage: { Bytes: await forAnalysis(target) },
          // 0 returns every target face with its similarity, which the clone check needs.
          SimilarityThreshold: 0,
          QualityFilter: "NONE",
        }),
      );
      const faces = [
        ...(res.FaceMatches ?? []).map((m) => ({ box: toBox(m.Face?.BoundingBox), similarity: m.Similarity ?? 0 })),
        ...(res.UnmatchedFaces ?? []).map((u) => ({ box: toBox(u.BoundingBox), similarity: 0 })),
      ].sort((a, b) => b.similarity - a.similarity);
      return { sourceFaceFound: true, faces };
    } catch (err) {
      // Rekognition rejects a target without faces as InvalidParameterException.
      if (err instanceof Error && err.name === "InvalidParameterException") {
        return { sourceFaceFound: !/source/i.test(err.message), faces: [] };
      }
      throw explain(err);
    }
  }

  async moderate(image: Buffer): Promise<ModerationLabel[]> {
    const res = await rk()
      .send(
        new DetectModerationLabelsCommand({
          Image: { Bytes: await forAnalysis(image) },
          MinConfidence: Math.min(50, env().MODERATION_MIN_CONFIDENCE),
        }),
      )
      .catch((err) => {
        throw explain(err);
      });
    return (res.ModerationLabels ?? []).map((l) => ({
      name: l.Name ?? "",
      parent: l.ParentName || undefined,
      topLevel: (l as { TaxonomyLevel?: number }).TaxonomyLevel === 1 ? l.Name : undefined,
      confidence: l.Confidence ?? 0,
    }));
  }

  async recognizeCelebrities(image: Buffer): Promise<CelebrityHit[]> {
    const res = await rk()
      .send(new RecognizeCelebritiesCommand({ Image: { Bytes: await forAnalysis(image) } }))
      .catch((err) => {
        throw explain(err);
      });
    return (res.CelebrityFaces ?? []).map((c) => ({
      name: c.Name ?? "unknown",
      id: c.Id,
      box: toBox(c.Face?.BoundingBox),
      confidence: c.MatchConfidence ?? 0,
    }));
  }
}

/**
 * Rekognition Face Liveness. The browser runs the Amplify FaceLivenessDetector
 * against the session id; the server then reads the result and takes the
 * reference image from AWS, never from the client.
 */
export class RekognitionLivenessService implements LivenessService {
  readonly provider = "rekognition";
  private readonly region = env().LIVENESS_AWS_REGION ?? env().AWS_REGION;
  private readonly client = rekognitionClient(this.region);

  async createSession(): Promise<LivenessSession> {
    const res = await this.client.send(new CreateFaceLivenessSessionCommand({ Settings: { AuditImagesLimit: 0 } }));
    if (!res.SessionId) throw new Error("Rekognition returned no liveness session id");
    return { sessionId: res.SessionId, provider: this.provider, region: this.region };
  }

  async getResult(sessionId: string): Promise<LivenessResult> {
    const res = await this.client.send(new GetFaceLivenessSessionResultsCommand({ SessionId: sessionId }));
    const bytes = res.ReferenceImage?.Bytes;
    return {
      status: (res.Status ?? "FAILED") as LivenessResult["status"],
      confidence: res.Confidence ?? 0,
      referenceImage: bytes ? Buffer.from(bytes) : undefined,
    };
  }
}
