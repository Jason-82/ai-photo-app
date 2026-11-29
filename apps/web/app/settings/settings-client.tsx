"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Input, Notice } from "@/components/ui";
import { authClient } from "@/lib/auth-client";
import { api } from "@/lib/client";

export function MarkToggle({ initial }: { initial: boolean }) {
  const [on, setOn] = useState(initial);
  return (
    <label className="flex items-center justify-between gap-3 text-[15px]">
      <span>Add the small visible "AI" mark by default</span>
      <input
        type="checkbox"
        role="switch"
        aria-checked={on}
        className="size-5 accent-[var(--accent)]"
        checked={on}
        onChange={async (e) => {
          setOn(e.target.checked);
          await api("/api/account/settings", { body: { visibleMarkDefault: e.target.checked } });
        }}
      />
    </label>
  );
}

export function DeleteAccount() {
  const router = useRouter();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="space-y-2"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await api("/api/account", { method: "DELETE", body: { confirm: text } });
          await authClient.signOut().catch(() => {});
          router.push("/sign-in?deleted=1");
          router.refresh();
        } catch (err) {
          setError((err as Error).message);
        }
      }}
    >
      <Input
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Type DELETE to confirm"
        aria-label="Type DELETE to confirm"
      />
      <Button type="submit" variant="danger" disabled={text !== "DELETE"}>
        Delete my account and data
      </Button>
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </form>
  );
}

export function SignOutButton() {
  const router = useRouter();
  return (
    <Button
      variant="secondary"
      block
      onClick={async () => {
        await authClient.signOut();
        router.push("/");
        router.refresh();
      }}
    >
      Sign out
    </Button>
  );
}
