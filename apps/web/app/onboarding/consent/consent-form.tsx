"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Notice } from "@/components/ui";
import { api } from "@/lib/client";

export function ConsentForm({ version }: { version: string }) {
  const router = useRouter();
  const [bio, setBio] = useState(false);
  const [terms, setTerms] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(decline: boolean) {
    setBusy(true);
    setError(null);
    try {
      await api("/api/onboarding/consent", { body: decline ? { decline: true } : { biometric: bio, terms } });
      router.push(decline ? "/?declined=1" : "/onboarding/verify");
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <label className="flex items-start gap-3 text-[15px]">
        <input type="checkbox" className="mt-1 size-4 accent-[var(--accent)]" checked={bio} onChange={(e) => setBio(e.target.checked)} />
        <span>I consent to the collection and use of my face geometry as described above (notice version {version}).</span>
      </label>
      <label className="flex items-start gap-3 text-[15px]">
        <input
          type="checkbox"
          className="mt-1 size-4 accent-[var(--accent)]"
          checked={terms}
          onChange={(e) => setTerms(e.target.checked)}
        />
        <span>
          I agree to the{" "}
          <a className="underline" href="/legal/terms" target="_blank" rel="noopener">
            Terms
          </a>{" "}
          and will only upload photos of myself.
        </span>
      </label>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <Button block disabled={!bio || !terms || busy} onClick={() => submit(false)}>
        I agree
      </Button>
      <Button block variant="ghost" disabled={busy} onClick={() => submit(true)}>
        I don't agree. Delete my sign-up.
      </Button>
      <p className="text-xs text-muted">No checkbox, no account: we can't run the selfie check without your consent.</p>
    </div>
  );
}
