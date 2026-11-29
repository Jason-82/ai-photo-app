"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Notice } from "@/components/ui";
import { api } from "@/lib/client";

export function AgeForm() {
  const router = useRouter();
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await api("/api/onboarding/age", { body: { confirm: true } });
          router.push("/onboarding/consent");
        } catch (err) {
          setError((err as Error).message);
          setBusy(false);
        }
      }}
    >
      <label className="flex items-start gap-3 text-[15px]">
        <input
          type="checkbox"
          className="mt-1 size-4 accent-[var(--accent)]"
          checked={checked}
          onChange={(e) => setChecked(e.target.checked)}
        />
        <span>I am 18 years of age or older.</span>
      </label>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <Button type="submit" block disabled={!checked || busy}>
        Continue
      </Button>
    </form>
  );
}
