"use client";

import { useState } from "react";
import { Button } from "@/components/ui";
import { api } from "@/lib/client";

export function BuyButton({ packId }: { packId: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const { url } = await api<{ url: string }>("/api/credits/checkout", { body: { packId } });
          window.location.href = url;
        } catch (e) {
          alert((e as Error).message);
          setBusy(false);
        }
      }}
    >
      {busy ? "…" : "Buy"}
    </Button>
  );
}
