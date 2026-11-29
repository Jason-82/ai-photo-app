"use client";

import Script from "next/script";
import { useState } from "react";
import { Button, Input, Label, Notice, Select, Textarea } from "@/components/ui";
import { ClientApiError, downscaleForUpload, readJson, UPLOAD_TARGET_BYTES } from "@/lib/client";

/** A Turnstile token works once and the server checks it first, so get a fresh one after any failed attempt. */
function resetSpamCheck() {
  (window as { turnstile?: { reset(): void } }).turnstile?.reset();
}

export function TakedownForm({ siteKey }: { siteKey: string | null }) {
  const [done, setDone] = useState<{ number: string; dueAt: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (done) {
    return (
      <Notice tone="ok">
        <div className="text-base font-semibold">Request {done.number}</div>
        We've emailed you a copy. We'll act by {new Date(done.dueAt).toLocaleString()} and tell you the outcome.
      </Notice>
    );
  }

  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          const form = new FormData(e.currentTarget);
          const evidence = form.get("evidence");
          // Send a JPEG as it is when it fits: our results are JPEGs, and re-encoding would strip the Content
          // Credentials we match on. Convert anything else (HEIC, big PNG screenshots) and shrink files over
          // the host's upload limit; matching then falls back to the image's look.
          if (evidence instanceof File && evidence.size > 0 && (evidence.type !== "image/jpeg" || evidence.size > UPLOAD_TARGET_BYTES))
            form.set("evidence", await downscaleForUpload(evidence), "evidence.jpg");
          const res = await fetch("/api/takedown", { method: "POST", body: form });
          const data = await readJson<{ number: string; dueAt: string; error?: { message?: string } }>(res);
          if (res.ok) setDone(data);
          else {
            setError(data.error?.message ?? "Couldn't send the request.");
            resetSpamCheck();
          }
        } catch (err) {
          setError(err instanceof ClientApiError ? err.message : "Couldn't send the request. Check your connection.");
          resetSpamCheck();
        } finally {
          setBusy(false);
        }
      }}
    >
      <div>
        <Label htmlFor="requesterName">Your name</Label>
        <Input id="requesterName" name="requesterName" required minLength={2} maxLength={120} autoComplete="name" />
      </div>
      <div>
        <Label htmlFor="requesterContact">Your email</Label>
        <Input id="requesterContact" name="requesterContact" type="email" required autoComplete="email" />
      </div>
      <div>
        <Label htmlFor="relationship">You are</Label>
        <Select id="relationship" name="relationship" defaultValue="self">
          <option value="self">The person shown in the image</option>
          <option value="representative">Authorized to act for that person</option>
          <option value="other">Someone else reporting it</option>
        </Select>
      </div>
      <div>
        <Label htmlFor="imageRef" hint="(optional)">
          Where you saw it
        </Label>
        <Input id="imageRef" name="imageRef" placeholder="A link to the post or page" maxLength={2000} />
      </div>
      <div>
        <Label htmlFor="evidence" hint="(optional but helps us find it)">
          A copy or screenshot of the image
        </Label>
        <input id="evidence" name="evidence" type="file" accept="image/*" className="block w-full text-sm" />
      </div>
      <div>
        <Label htmlFor="description">What's wrong</Label>
        <Textarea
          id="description"
          name="description"
          required
          minLength={10}
          maxLength={4000}
          placeholder="For example: this shows me and I never agreed to it."
        />
      </div>
      <label className="flex items-start gap-3 text-sm">
        <input type="checkbox" name="attest" required className="mt-0.5 size-4 accent-[var(--accent)]" />
        <span>
          I believe in good faith that this image was made or shared without the consent of the person shown, and the information here is
          accurate.
        </span>
      </label>
      {siteKey ? (
        <>
          <Script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer />
          <div className="cf-turnstile" data-sitekey={siteKey} />
        </>
      ) : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <Button type="submit" block disabled={busy}>
        {busy ? "Sending…" : "Send removal request"}
      </Button>
      <p className="text-xs text-muted">
        If the image shows intimate content of a real person, it may also be reportable under the federal TAKE IT DOWN Act. We remove such
        images and any copies we hold within 48 hours.
      </p>
    </form>
  );
}
