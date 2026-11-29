"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, ButtonLink, Card, Notice } from "@/components/ui";
import { api } from "@/lib/client";

export function ResultActions({
  id,
  favorited,
  markDefault,
  requestId,
}: {
  id: string;
  favorited: boolean;
  markDefault: boolean;
  requestId: string;
}) {
  const router = useRouter();
  const [fav, setFav] = useState(favorited);
  const [mark, setMark] = useState(markDefault);
  const [msg, setMsg] = useState<{ tone: "ok" | "danger"; text: string } | null>(null);
  const [confirming, setConfirming] = useState(false);

  return (
    <Card className="mt-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          onClick={async () => {
            try {
              const { url } = await api<{ url: string }>(`/api/results/${id}/download?mark=${mark ? 1 : 0}&format=json`);
              window.location.href = url;
            } catch (e) {
              setMsg({ tone: "danger", text: (e as Error).message });
            }
          }}
        >
          Download full size
        </Button>
        <Button
          variant="secondary"
          onClick={async () => {
            await api(`/api/results/${id}`, { method: "PATCH", body: { favorited: !fav } });
            setFav(!fav);
          }}
        >
          {fav ? "★ Favorited" : "☆ Favorite"}
        </Button>
        <ButtonLink variant="secondary" href={`/requests/${requestId}`}>
          Refine
        </ButtonLink>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={mark} onChange={(e) => setMark(e.target.checked)} />
        Add the small visible "AI" mark
      </label>
      <div className="flex flex-wrap gap-x-4 gap-y-2 border-t border-line pt-3 text-sm text-muted">
        <button
          type="button"
          className="underline"
          onClick={async () => {
            await api(`/api/results/${id}/feedback`, { body: { kind: "not_me" } });
            setMsg({ tone: "ok", text: "Thanks. We use this to improve likeness." });
          }}
        >
          Doesn't look like me
        </button>
        {confirming ? (
          <span className="flex items-center gap-2">
            Delete for good?
            <Button
              variant="danger"
              className="px-3 py-1 text-sm"
              onClick={async () => {
                await api(`/api/results/${id}`, { method: "DELETE" });
                router.push("/library");
                router.refresh();
              }}
            >
              Delete
            </Button>
            <button type="button" className="underline" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </span>
        ) : (
          <button type="button" className="text-danger underline" onClick={() => setConfirming(true)}>
            Delete photo
          </button>
        )}
      </div>
      {msg ? <Notice tone={msg.tone}>{msg.text}</Notice> : null}
    </Card>
  );
}
