"use client";

import { useState } from "react";
import { Button, Input, Label, Notice } from "@/components/ui";
import { authClient } from "@/lib/auth-client";

export function SignInForm({ google, apple }: { google: boolean; apple: boolean }) {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function sendLink(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await authClient.signIn.magicLink({ email, callbackURL: "/onboarding", errorCallbackURL: "/sign-in" });
    setBusy(false);
    if (res.error) setError(res.error.message ?? "Couldn't send the link.");
    else setSent(true);
  }

  if (sent) {
    return (
      <Notice tone="ok">
        Check <b>{email}</b> for a sign-in link. It expires in 15 minutes.
      </Notice>
    );
  }

  return (
    <div className="space-y-4">
      <form onSubmit={sendLink} className="space-y-3">
        <div>
          <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
          />
        </div>
        <Button type="submit" block disabled={busy}>
          {busy ? "Sending…" : "Email me a sign-in link"}
        </Button>
      </form>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {google || apple ? (
        <div className="space-y-2 border-t border-line pt-4">
          {apple ? (
            <Button variant="secondary" block onClick={() => authClient.signIn.social({ provider: "apple", callbackURL: "/onboarding" })}>
              Continue with Apple
            </Button>
          ) : null}
          {google ? (
            <Button variant="secondary" block onClick={() => authClient.signIn.social({ provider: "google", callbackURL: "/onboarding" })}>
              Continue with Google
            </Button>
          ) : null}
        </div>
      ) : null}
      <p className="text-xs text-muted">You must be 18 or older. By continuing you agree to the Terms and Privacy Policy.</p>
    </div>
  );
}
