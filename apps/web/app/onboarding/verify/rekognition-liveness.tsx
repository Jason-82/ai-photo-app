"use client";

import "@aws-amplify/ui-react/styles.css";
import { FaceLivenessDetector } from "@aws-amplify/ui-react-liveness";
import { Amplify } from "aws-amplify";
import { useEffect, useState } from "react";

/**
 * Amazon Rekognition Face Liveness in the browser. The video streams straight
 * to AWS using temporary credentials from a Cognito identity pool
 * (LIVENESS_IDENTITY_POOL_ID) whose role allows only
 * rekognition:StartFaceLivenessSession. The server then reads the result.
 * Sessions expire about 3 minutes after they are created.
 */
export default function RekognitionLiveness({
  session,
  onDone,
  onError,
}: {
  session: { sessionId: string; region?: string; identityPoolId?: string };
  onDone: () => void;
  onError: (message: string) => void;
}) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!session.identityPoolId) {
      onError("Liveness isn't configured: set LIVENESS_IDENTITY_POOL_ID.");
      return;
    }
    Amplify.configure({ Auth: { Cognito: { identityPoolId: session.identityPoolId, allowGuestAccess: true } } });
    setReady(true);
  }, [session.identityPoolId, onError]);
  if (!ready) return null;
  return (
    <FaceLivenessDetector
      sessionId={session.sessionId}
      region={session.region ?? "us-east-1"}
      onAnalysisComplete={async () => onDone()}
      onError={(err) => onError(err.error?.message ?? "The selfie check failed. Please try again.")}
    />
  );
}
