"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Notice } from "@/components/ui";
import { api } from "@/lib/client";

export function PayButton(props: { pack: string; session: string; sig: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Button
        block
        onClick={async () => {
          try {
            await api("/api/dev/checkout", { body: props });
            router.push("/credits?purchase=success");
            router.refresh();
          } catch (e) {
            setError((e as Error).message);
          }
        }}
      >
        Pay (test)
      </Button>
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </>
  );
}
