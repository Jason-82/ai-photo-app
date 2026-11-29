"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Notice, Spinner } from "@/components/ui";
import { api, downscaleForUpload } from "@/lib/client";

type Session = { sessionId: string; provider: string; region?: string; identityPoolId?: string };

const RekognitionLiveness = dynamic(() => import("./rekognition-liveness"), { ssr: false, loading: () => <Spinner /> });

export function VerifyClient({ provider }: { provider: "mock" | "rekognition" }) {
  const router = useRouter();
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const start = useCallback(async () => {
    setError(null);
    setSession(null);
    try {
      setSession(await api<Session>("/api/verify/liveness", { body: {} }));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void start();
  }, [start]);

  const complete = useCallback(
    async (sessionId: string) => {
      setBusy(true);
      try {
        await api("/api/verify/complete", { body: { sessionId } });
        router.push("/onboarding/welcome");
        router.refresh();
      } catch (e) {
        setError((e as Error).message);
        setBusy(false);
        void start();
      }
    },
    [router, start],
  );

  if (error && !session) {
    return (
      <div className="space-y-3">
        <Notice tone="danger">{error}</Notice>
        <Button onClick={start}>Try again</Button>
      </div>
    );
  }
  if (!session) return <Spinner />;
  return (
    <div className="space-y-4">
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {busy ? (
        <div className="flex items-center gap-2 text-[15px]">
          <Spinner /> Checking your selfie…
        </div>
      ) : provider === "rekognition" ? (
        <RekognitionLiveness
          session={session}
          onDone={() => complete(session.sessionId)}
          onError={(m) => {
            setError(m);
            void start();
          }}
        />
      ) : (
        <MockCapture sessionId={session.sessionId} onCaptured={() => complete(session.sessionId)} onError={setError} />
      )}
    </div>
  );
}

/** Development stand-in for Face Liveness: a camera snapshot, or a file if there's no camera. */
function MockCapture({ sessionId, onCaptured, onError }: { sessionId: string; onCaptured: () => void; onError: (m: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [camera, setCamera] = useState<"starting" | "on" | "off">("starting");

  useEffect(() => {
    let stream: MediaStream | undefined;
    navigator.mediaDevices
      ?.getUserMedia({ video: { facingMode: "user", width: { ideal: 1280 } }, audio: false })
      .then((s) => {
        stream = s;
        const v = video.current;
        if (!v) return;
        // Ready once a frame has arrived: before that the video has no size and a snapshot would be empty.
        v.addEventListener("loadeddata", () => setCamera("on"), { once: true });
        v.srcObject = s;
        v.play().catch(() => {});
      })
      .catch(() => setCamera("off"));
    if (!navigator.mediaDevices) setCamera("off");
    return () => {
      for (const t of stream?.getTracks() ?? []) t.stop();
    };
  }, []);

  async function send(blob: Blob) {
    const form = new FormData();
    form.set("sessionId", sessionId);
    form.set("file", blob, "selfie.jpg");
    try {
      await api("/api/verify/dev-capture", { form });
      onCaptured();
    } catch (e) {
      onError((e as Error).message);
    }
  }

  function snap() {
    const v = video.current;
    if (!v?.videoWidth || !v.videoHeight) {
      onError("The camera isn't ready yet. Try again in a moment.");
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    canvas.getContext("2d")!.drawImage(v, 0, 0);
    canvas.toBlob((b) => (b ? send(b) : onError("Couldn't take the selfie. Try again.")), "image/jpeg", 0.92);
  }

  return (
    <div className="space-y-3">
      {camera !== "off" ? (
        <>
          <video ref={video} playsInline muted className="aspect-[3/4] w-full rounded-xl bg-black object-cover [transform:scaleX(-1)]" />
          <Button block onClick={snap} disabled={camera !== "on"}>
            Take selfie
          </Button>
        </>
      ) : (
        <Notice>No camera found. Choose a clear photo of your face instead (development only).</Notice>
      )}
      <label className="block text-center text-sm text-muted">
        <span className="underline">Or choose a photo</span>
        <input
          data-testid="selfie-file"
          type="file"
          accept="image/*"
          className="sr-only"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            try {
              send(await downscaleForUpload(file, 1600));
            } catch (err) {
              onError((err as Error).message);
            }
          }}
        />
      </label>
    </div>
  );
}
