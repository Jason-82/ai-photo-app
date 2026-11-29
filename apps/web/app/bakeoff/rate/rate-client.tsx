"use client";

import { useCallback, useEffect, useState } from "react";
import { Button, Card, cx, Notice, Spinner } from "@/components/ui";

type Next =
  | { done: true; rated: number }
  | { done: false; rated: number; kind: "stranger" | "self"; image: { id: string; url: string }; references: string[]; request: string };

const ARTIFACTS = ["hands", "extra limbs", "warped face", "garbled text", "looks pasted in", "plastic skin"];

function Scale({ value, onChange, labels }: { value: number; onChange: (n: number) => void; labels: [string, string] }) {
  return (
    <div>
      <div className="flex gap-1.5">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            aria-pressed={value === n}
            onClick={() => onChange(n)}
            className={cx(
              "size-11 rounded-xl border-2 text-base font-medium",
              value === n ? "border-accent bg-accent-soft text-accent" : "border-line bg-card",
            )}
          >
            {n}
          </button>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-xs text-muted">
        <span>{labels[0]}</span>
        <span>{labels[1]}</span>
      </div>
    </div>
  );
}

/** Blind rating for the Phase 0 bake-off: raters never see which model or mode made an image. */
export function RateClient({ token }: { token: string }) {
  const [next, setNext] = useState<Next | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [same, setSame] = useState(0);
  const [real, setReal] = useState<boolean | null>(null);
  const [match, setMatch] = useState(0);
  const [artifacts, setArtifacts] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    const res = await fetch(`/api/bakeoff/next?token=${encodeURIComponent(token)}`);
    const data = await res.json();
    if (!res.ok) return setError(data.error?.message ?? "This link doesn't work.");
    setNext(data);
    setSame(0);
    setReal(null);
    setMatch(0);
    setArtifacts([]);
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!next) return <Spinner />;
  if (next.done) return <Notice tone="ok">All done, thank you! You rated {next.rated} photos.</Notice>;

  const self = next.kind === "self";
  return (
    <div className="space-y-4">
      <div className="flex items-baseline justify-between">
        <h1 className="text-xl font-semibold">Rate this photo</h1>
        <span className="text-sm text-muted">{next.rated} rated</span>
      </div>
      <Card className="space-y-2 p-3">
        <div className="text-xs font-medium uppercase tracking-wide text-muted">
          {self ? "Your reference photos" : "Reference photos of the person"}
        </div>
        <div className="flex gap-2 overflow-x-auto">
          {next.references.map((u) => (
            // biome-ignore lint/performance/noImgElement: signed private URLs
            <img key={u} src={u} alt="" className="h-28 rounded-lg object-cover" />
          ))}
        </div>
      </Card>
      {/* biome-ignore lint/performance/noImgElement: signed private URLs */}
      <img src={next.image.url} alt="Generated" className="w-full rounded-2xl border border-line" />
      <p className="text-sm text-muted">Requested: {next.request}</p>
      <Card className="space-y-5">
        <div>
          <div className="mb-2 font-medium">
            {self ? "Does this look like you?" : "Is the main person the same person as in the references?"}
          </div>
          <Scale value={same} onChange={setSame} labels={["Not at all", "Definitely"]} />
        </div>
        <div>
          <div className="mb-2 font-medium">Could this pass as a real photo?</div>
          <div className="flex gap-2">
            <Button variant={real === true ? "primary" : "secondary"} onClick={() => setReal(true)}>
              Yes
            </Button>
            <Button variant={real === false ? "primary" : "secondary"} onClick={() => setReal(false)}>
              No
            </Button>
          </div>
        </div>
        <div>
          <div className="mb-2 font-medium">Anything wrong?</div>
          <div className="flex flex-wrap gap-2">
            {ARTIFACTS.map((a) => (
              <button
                key={a}
                type="button"
                aria-pressed={artifacts.includes(a)}
                onClick={() => setArtifacts((x) => (x.includes(a) ? x.filter((y) => y !== a) : [...x, a]))}
                className={cx(
                  "rounded-full border px-3 py-1 text-sm",
                  artifacts.includes(a) ? "border-danger bg-danger-soft text-danger" : "border-line",
                )}
              >
                {a}
              </button>
            ))}
          </div>
        </div>
        <div>
          <div className="mb-2 font-medium">Does it match the request?</div>
          <Scale value={match} onChange={setMatch} labels={["No", "Exactly"]} />
        </div>
        <Button
          block
          disabled={!same || real === null || !match || busy}
          onClick={async () => {
            setBusy(true);
            const res = await fetch("/api/bakeoff/ratings", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ token, imageId: next.image.id, samePerson: same, realPhoto: real, artifacts, promptMatch: match }),
            });
            setBusy(false);
            if (!res.ok) setError((await res.json()).error?.message ?? "Couldn't save.");
            else void load();
          }}
        >
          Save and next
        </Button>
      </Card>
    </div>
  );
}
