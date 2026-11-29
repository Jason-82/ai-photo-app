"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/client";
import { Button, Input, Notice } from "./ui";

/** A button that POSTs a fixed JSON body (plus an optional typed note) to an admin endpoint. */
export function AdminAction({
  endpoint,
  body,
  label,
  variant = "secondary",
  confirm,
  noteField,
  method = "POST",
}: {
  endpoint: string;
  body: Record<string, unknown>;
  label: string;
  variant?: "primary" | "secondary" | "danger" | "ghost";
  confirm?: string;
  noteField?: { name: string; placeholder: string; required?: boolean; type?: "text" | "number" };
  method?: "POST" | "DELETE";
}) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        {noteField ? (
          <Input
            className="max-w-xs"
            type={noteField.type ?? "text"}
            value={note}
            placeholder={noteField.placeholder}
            onChange={(e) => setNote(e.target.value)}
            aria-label={noteField.placeholder}
          />
        ) : null}
        <Button
          variant={variant}
          disabled={busy || (noteField?.required && !note.trim())}
          onClick={async () => {
            if (confirm && !window.confirm(confirm)) return;
            setBusy(true);
            setError(null);
            try {
              const extra = noteField ? { [noteField.name]: noteField.type === "number" ? Number(note) : note } : {};
              await api(endpoint, { method, body: { ...body, ...extra } });
              setNote("");
              router.refresh();
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {label}
        </Button>
      </div>
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </div>
  );
}
