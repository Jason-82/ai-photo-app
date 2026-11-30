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

export function PassMarkSetting(props: { initial: number | null; defaultMark: number; min: number; max: number; simulated: boolean }) {
  const { defaultMark, min, max } = props;
  const router = useRouter();
  const [value, setValue] = useState(props.initial === null ? "" : String(props.initial));
  const [saved, setSaved] = useState<number | null>(props.initial);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "danger"; text: string } | null>(null);

  async function save(mark: number | null) {
    setBusy(true);
    setMsg(null);
    try {
      const res = await api<{ likenessThreshold: number | null }>("/api/account/settings", { body: { likenessThreshold: mark } });
      setSaved(res.likenessThreshold);
      setValue(res.likenessThreshold === null ? "" : String(res.likenessThreshold));
      setMsg({
        tone: "ok",
        text:
          res.likenessThreshold === null
            ? `Saved. You're using the default pass mark, ${defaultMark}.`
            : props.simulated
              ? `Saved: ${res.likenessThreshold}. It takes effect once real face checks are on; until then new photos use ${defaultMark}.`
              : `Saved. New photos need a face match of ${res.likenessThreshold} or more.`,
      });
      // So going back to this page later shows the saved value.
      router.refresh();
    } catch (err) {
      setMsg({ tone: "danger", text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim() === "") return void save(null);
        // A decimal comma (99,5) is fine too.
        const n = Number(value.trim().replace(",", "."));
        if (!Number.isFinite(n) || n < min || n > max) {
          setMsg({ tone: "danger", text: `Enter a number from ${min} to ${max}.` });
          return;
        }
        void save(n);
      }}
    >
      <p className="text-sm text-muted">
        We score every picture for how closely its face matches your photos, from 0 to 100, and hold back any under your pass mark. Higher
        is stricter: you may wait a little longer, but the photos you get look more like you.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={value}
          placeholder={String(defaultMark)}
          onChange={(e) => setValue(e.target.value)}
          aria-label="Face match pass mark"
          className="w-28"
        />
        <Button type="submit" disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </Button>
        {saved !== null ? (
          <Button type="button" variant="secondary" disabled={busy} onClick={() => void save(null)}>
            Use the default ({defaultMark})
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-muted">
        Any number from {min} to {max}. Empty means the default, {defaultMark}.
        {props.simulated ? " Face checks are simulated on this server, so the default applies until real ones are switched on." : ""}
      </p>
      {msg ? <Notice tone={msg.tone}>{msg.text}</Notice> : null}
    </form>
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
