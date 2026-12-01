"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button, ButtonLink, Card, cx, Input, Notice, Spinner } from "@/components/ui";
import { api } from "@/lib/client";

type View = {
  id: string;
  kind: "generate" | "refine";
  status: string;
  note: string | null;
  mode: "exact" | "reimagine";
  aspect: string;
  parentRequestId: string | null;
  refineText: string | null;
  progress: { batches: number; generated: number; passed: number; total: number };
  results: { id: string; rank: number; width: number; height: number; favorited: boolean; labeled: boolean; previewUrl: string }[];
};

const TERMINAL = new Set(["complete", "partial", "failed", "refused"]);
const STAGES: [string, string][] = [
  ["writing_prompt", "Writing your scene"],
  ["generating", "Making {n} versions"],
  ["checking", "Making a few more (some didn't pass)"],
  ["finishing", "Adding AI labels"],
];
function AdminScoreLine({ admin, resultId }: { admin: AdminInfo; resultId: string }) {
  const info = admin.byResult[resultId];
  const checker = admin.checkedBy.includes("rekognition") ? "Amazon face check" : "simulated face check";
  return (
    <p className="rounded-xl bg-accent-soft px-3 py-2 text-sm text-accent">
      <span className="font-semibold">Admins only:</span>{" "}
      {info?.score != null ? `face match ${(Math.floor(info.score * 100) / 100).toFixed(2)} (${checker})` : "face match not scored yet"}
      {info ? ` · ${info.model}` : ""} ·{" "}
      <a href="#face-check" className="underline">
        all {admin.pictures} pictures and scores
      </a>
    </p>
  );
}

const SUGGESTIONS = ["make it sunset", "move everyone closer", "warmer light", "less crowded background", "make me smile more"];

/** Admins only: each shown photo's face score and the model that made it. */
type AdminInfo = {
  pictures: number;
  checkedBy: string[];
  byResult: Record<string, { score: number | null; model: string }>;
};

export function RequestClient({
  initial,
  markDefault,
  credits,
  credentials,
  versions,
  admin,
}: {
  initial: View;
  markDefault: boolean;
  credits: number;
  credentials: boolean;
  /** How many pictures a request or refinement makes (CANDIDATES_PER_BATCH). */
  versions: number;
  admin?: AdminInfo;
}) {
  const router = useRouter();
  const [view, setView] = useState<View>(initial);
  const [selected, setSelected] = useState<string | null>(initial.results[0]?.id ?? null);
  const [refineText, setRefineText] = useState("");
  const [mark, setMark] = useState(markDefault);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "danger"; text: string } | null>(null);
  const started = useState(() => Date.now())[0];
  const [elapsed, setElapsed] = useState(0);

  const done = TERMINAL.has(view.status);
  // Re-render the server parts of the page (the admin face check panel) once a running request finishes.
  const wasRunning = useRef(!TERMINAL.has(initial.status));
  useEffect(() => {
    if (done && wasRunning.current) {
      wasRunning.current = false;
      router.refresh();
    }
  }, [done, router]);
  useEffect(() => {
    if (done) return;
    const t = setInterval(async () => {
      try {
        const v = await api<View>(`/api/requests/${view.id}`);
        setView(v);
        if (!selected && v.results[0]) setSelected(v.results[0].id);
      } catch {}
      setElapsed(Math.round((Date.now() - started) / 1000));
    }, 1500);
    return () => clearInterval(t);
  }, [done, view.id, selected, started]);

  const current = view.results.find((r) => r.id === selected) ?? view.results[0];

  async function refine(text: string) {
    if (!current || !text.trim()) return;
    setBusy("refine");
    setMsg(null);
    try {
      const res = await api<{ id: string }>(`/api/requests/${view.id}/refine`, { body: { resultId: current.id, text } });
      router.push(`/requests/${res.id}`);
    } catch (e) {
      setMsg({ tone: "danger", text: (e as Error).message });
      setBusy(null);
    }
  }

  async function download() {
    if (!current) return;
    setBusy("download");
    try {
      const { url } = await api<{ url: string }>(`/api/results/${current.id}/download?mark=${mark ? 1 : 0}&format=json`);
      window.location.href = url;
    } catch (e) {
      setMsg({ tone: "danger", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function favorite() {
    if (!current) return;
    const favorited = !current.favorited;
    await api(`/api/results/${current.id}`, { method: "PATCH", body: { favorited } });
    setView((v) => ({ ...v, results: v.results.map((r) => (r.id === current.id ? { ...r, favorited } : r)) }));
  }

  async function feedback(kind: "not_me" | "artifact" | "inappropriate") {
    if (!current) return;
    await api(`/api/results/${current.id}/feedback`, { body: { kind } });
    setMsg({
      tone: "ok",
      text: kind === "not_me" ? "Thanks. We use this to improve likeness." : "Thanks for the report. We'll review it.",
    });
  }

  if (!done) {
    const idx = Math.max(
      0,
      STAGES.findIndex(([s]) => s === view.status),
    );
    return (
      <Card className="space-y-5" aria-live="polite">
        <div>
          <h1 className="text-xl font-semibold">{view.kind === "refine" ? `Refining: "${view.refineText}"` : "Making your photos"}</h1>
          <p className="text-sm text-muted">Usually under a minute. You can leave this page; your photos will be in your library.</p>
        </div>
        <ol className="space-y-2.5">
          {STAGES.filter(([s]) => s !== "checking" || view.status === "checking").map(([s, stage], i) => {
            const label = s === "finishing" && !credentials ? "Finishing up" : stage.replace("{n}", String(versions));
            return (
              <li key={s} className={cx("flex items-center gap-2.5 text-[15px]", i > idx && "text-muted")}>
                {i < idx ? (
                  <span className="text-ok">✓</span>
                ) : i === idx ? (
                  <Spinner />
                ) : (
                  <span className="inline-block size-4 rounded-full border border-line" />
                )}
                {label}
                {s === "generating" && i === idx && view.progress.total ? (
                  <span className="text-sm text-muted">
                    {view.progress.generated}/{view.progress.total} done · {view.progress.passed} passed checks
                  </span>
                ) : null}
              </li>
            );
          })}
        </ol>
        <div className="grid grid-cols-2 gap-2">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="shimmer aspect-[4/5] rounded-xl" />
          ))}
        </div>
        <p className="text-xs text-muted tabular-nums">{elapsed}s</p>
      </Card>
    );
  }

  if (!view.results.length) {
    return (
      <Card className="space-y-4">
        <h1 className="text-xl font-semibold">{view.status === "refused" ? "We can't make that one" : "No photos this time"}</h1>
        <Notice tone={view.status === "refused" ? "warn" : "danger"}>{view.note ?? "Something went wrong."}</Notice>
        <ButtonLink href="/create" block>
          Try again
        </ButtonLink>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{view.kind === "refine" ? "Refined" : "Your photos"}</h1>
          {view.parentRequestId ? (
            <Link href={`/requests/${view.parentRequestId}`} className="text-sm text-muted underline">
              Back to previous version
            </Link>
          ) : null}
        </div>
        {(current ? current.labeled : credentials) ? (
          <span className="rounded-full bg-accent-soft px-2.5 py-1 text-xs font-medium text-accent">AI-labeled</span>
        ) : null}
      </div>
      {view.note ? <Notice tone="warn">{view.note}</Notice> : null}
      {current ? (
        // biome-ignore lint/performance/noImgElement: signed private URLs
        <img src={current.previewUrl} alt="You in the generated scene" className="w-full rounded-2xl border border-line" />
      ) : null}
      {admin && current ? <AdminScoreLine admin={admin} resultId={current.id} /> : null}
      <div className="grid grid-cols-4 gap-2">
        {view.results.map((r) => (
          <button
            key={r.id}
            type="button"
            aria-pressed={r.id === current?.id}
            onClick={() => setSelected(r.id)}
            className={cx("overflow-hidden rounded-xl border-2", r.id === current?.id ? "border-accent" : "border-transparent")}
          >
            {/* biome-ignore lint/performance/noImgElement: signed private URLs */}
            <img src={r.previewUrl} alt={`Option ${r.rank}`} className="aspect-[4/5] w-full object-cover" />
          </button>
        ))}
      </div>

      <Card className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={download} disabled={busy === "download"}>
            {busy === "download" ? "Preparing…" : "Download"}
          </Button>
          <Button variant="secondary" onClick={favorite}>
            {current?.favorited ? "★ Favorited" : "☆ Favorite"}
          </Button>
          <label className="ml-auto flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={mark} onChange={(e) => setMark(e.target.checked)} />
            Visible "AI" mark
          </label>
        </div>
        {current?.labeled ? (
          <p className="text-xs text-muted">Downloads always carry Content Credentials saying the image was made with AI.</p>
        ) : null}
      </Card>

      <Card className="space-y-3">
        <div className="font-medium">Refine this one</div>
        <div className="flex flex-wrap gap-2">
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setRefineText(s)}
              className="rounded-full border border-line px-3 py-1 text-sm hover:bg-bg"
            >
              {s}
            </button>
          ))}
        </div>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void refine(refineText);
          }}
        >
          <Input
            value={refineText}
            maxLength={300}
            onChange={(e) => setRefineText(e.target.value)}
            placeholder="Describe a change"
            aria-label="Describe a change"
          />
          <Button type="submit" disabled={!refineText.trim() || busy === "refine" || credits < 1}>
            {busy === "refine" ? "…" : "Refine"}
          </Button>
        </form>
        <p className="text-xs text-muted">A refinement makes {versions} new versions from this photo and uses 1 credit.</p>
      </Card>

      {msg ? <Notice tone={msg.tone}>{msg.text}</Notice> : null}
      <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm text-muted">
        <button type="button" className="underline" onClick={() => feedback("not_me")}>
          Doesn't look like me
        </button>
        <button type="button" className="underline" onClick={() => feedback("artifact")}>
          Something looks wrong
        </button>
        <button type="button" className="underline" onClick={() => feedback("inappropriate")}>
          Report inappropriate
        </button>
        <Link href="/create" className="ml-auto underline">
          New photo
        </Link>
      </div>
    </div>
  );
}
