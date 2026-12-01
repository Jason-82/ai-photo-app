import type { candidateReview } from "@app/core/admin";
import { Badge, Card } from "@/components/ui";

const REASONS: Record<string, string> = {
  likeness: "face",
  no_face: "no face",
  clone: "clone",
  quality: "quality",
  person_count: "people",
  celebrity: "celebrity",
  provider_blocked: "model refused",
  timeout: "timed out",
};

function reasonText(reasons: string[]): string {
  return reasons.map((r) => REASONS[r] ?? r.replace(/^unsafe:/, "").replace(/^quality:/, "")).join(", ") || "held back";
}

/** Two decimals, rounded down, so a score shown at or above the pass mark really is (99.86 isn't shown as 99.9). */
function score(n: number): string {
  return (Math.floor(n * 100) / 100).toFixed(2);
}

/**
 * The lines a picture's prompt got, shortened for the panel: "Framing: a close-up from about the chest
 * up, …" → ["Framing", "a close-up from about the chest up"]. Older pictures have one "Moment: …" line.
 */
function pictureLines(text: string): [string, string][] {
  const label: Record<string, string> = { Moment: "Pose", Framing: "Framing", Cast: "Friends", Expression: "Expression" };
  return text
    .split("\n")
    .map((line) => line.match(/^(\w+):\s*(.*)$/))
    .filter((m): m is RegExpMatchArray => Boolean(m && label[m[1]!]))
    .map((m) => [
      label[m[1]!]!,
      m[2]!
        .replace(/^unless the scene says otherwise, /, "")
        .split(/[;,]/)[0]!
        .trim(),
    ]);
}

function checkedByText(providers: string[]): string {
  if (!providers.length) return "faces not checked yet";
  return providers.map((p) => (p === "rekognition" ? "Amazon Rekognition" : p === "mock" ? "simulated face checks" : p)).join(" and ");
}

/**
 * Admins only: every picture the request made, shown or held back, with its
 * face score and model. For choosing a pass mark by eye and seeing which
 * model ran. Pictures are deleted 24 hours after the request.
 */
export function CandidateReview({ data }: { data: NonNullable<Awaited<ReturnType<typeof candidateReview>>> }) {
  const firstLine = data.request.error?.split("\n")[0];
  // Comparing models (COMPARE_MODELS): each model's best face score, side by side.
  const byModel = new Map<string, number[]>();
  for (const c of data.candidates)
    if (c.likenessScore !== null) byModel.set(c.modelLabel, [...(byModel.get(c.modelLabel) ?? []), c.likenessScore]);
  const modelsUsed = new Set(data.candidates.map((c) => c.model)).size;
  return (
    <Card id="face-check" className="mt-6 scroll-mt-24 space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold">Face check · admins only</h2>
        <span className="text-sm text-muted">
          Pass mark {data.passMark} · {checkedByText(data.checkedBy)} ·{" "}
          {modelsUsed > 1 ? `${modelsUsed} models` : (data.candidates[0]?.modelLabel ?? data.request.modelLabel)}
        </span>
      </div>
      <p className="text-xs text-muted">
        Every picture this request made. Its face score is its best match against your selfie and up to 3 of your photos (the first ones you
        picked), from 0 to 100. To pick a pass mark, find the best-scoring picture that doesn't look like you and set the mark just above
        it. The best 4 are picked by face score and realism together. Pictures are deleted after 24 hours.
      </p>
      {byModel.size > 1 ? (
        <p className="text-sm">
          <span className="font-medium">Models compared:</span>{" "}
          {[...byModel.entries()]
            .map(([label, scores]) => `${label}: best ${score(Math.max(...scores))} (${scores.length} pictures)`)
            .join(" · ")}
        </p>
      ) : null}
      {firstLine ? (
        <p className="line-clamp-3 rounded-lg bg-bg p-2 text-xs text-danger [overflow-wrap:anywhere]" title={firstLine}>
          {firstLine}
        </p>
      ) : null}
      {data.candidates.length === 0 ? <p className="text-sm text-muted">No pictures yet.</p> : null}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {data.candidates.map((c) => (
          <div key={c.id} className="space-y-1 text-xs">
            {c.imageAvailable ? (
              <a href={`/api/admin/images/candidate/${c.id}`} target="_blank" rel="noreferrer">
                {/* biome-ignore lint/performance/noImgElement: audit-logged admin image route */}
                <img
                  src={`/api/admin/images/candidate/${c.id}?thumb=1`}
                  alt={`Candidate ${c.batch}.${c.idx + 1}${c.likenessScore === null ? "" : `, face score ${score(c.likenessScore)}`}; opens full size`}
                  loading="lazy"
                  className="aspect-[4/5] w-full rounded-lg object-cover"
                />
              </a>
            ) : (
              <div className="flex aspect-[4/5] items-center justify-center rounded-lg bg-bg text-muted">
                {c.purged ? "Deleted" : "No picture"}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-sm font-semibold tabular-nums">{c.likenessScore === null ? "–" : score(c.likenessScore)}</span>
              {c.delivered ? (
                <Badge tone="ok">shown</Badge>
              ) : c.passed ? (
                <Badge>passed</Badge>
              ) : c.status === "error" ? (
                <Badge tone="danger">error</Badge>
              ) : c.status === "failed" ? (
                <Badge tone="warn">{reasonText(c.failReasons)}</Badge>
              ) : (
                <Badge>{c.status}</Badge>
              )}
            </div>
            <div className="text-muted">
              {c.modelLabel}
              {c.harmonized ? " · blended" : ""}
            </div>
            {c.realism !== null ? <div className="text-muted">Realism {c.realism}/10</div> : null}
            {c.moment ? (
              <div className="space-y-0.5 text-muted" title={c.moment}>
                {pictureLines(c.moment).map(([k, v]) => (
                  <div key={k}>
                    {k}: {v}
                  </div>
                ))}
              </div>
            ) : null}
            {c.error ? (
              <div className="line-clamp-2 text-danger [overflow-wrap:anywhere]" title={c.error}>
                {c.error}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </Card>
  );
}
