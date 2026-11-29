"use client";

import { useState } from "react";
import { Button, Card, Container, Input, Label, Notice, PageTitle } from "@/components/ui";

type Status = { number: string; status: string; openedAt: string; dueAt: string; resolvedAt: string | null };
const LABEL: Record<string, string> = {
  open: "Received",
  in_review: "In review",
  need_info: "We need more information",
  removed: "Removed",
  rejected: "Closed: no matching image found",
};

export default function TakedownStatusPage() {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <Container>
      <PageTitle>Removal request status</PageTitle>
      <Card>
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            setError(null);
            const res = await fetch("/api/takedown/status", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ number: f.get("number"), contact: f.get("contact") }),
            });
            const data = await res.json();
            if (res.ok) setStatus(data);
            else setError(data.error?.message ?? "Not found");
          }}
        >
          <div>
            <Label htmlFor="number">Request number</Label>
            <Input id="number" name="number" required placeholder="TD-261129-ABCDE" />
          </div>
          <div>
            <Label htmlFor="contact">The email you used</Label>
            <Input id="contact" name="contact" type="email" required />
          </div>
          <Button type="submit">Check</Button>
        </form>
      </Card>
      {error ? (
        <Notice tone="danger" className="mt-4">
          {error}
        </Notice>
      ) : null}
      {status ? (
        <Card className="mt-4 space-y-1 text-[15px]">
          <div className="font-semibold">{status.number}</div>
          <div>Status: {LABEL[status.status] ?? status.status}</div>
          <div className="text-muted">
            Received {new Date(status.openedAt).toLocaleString()} · due {new Date(status.dueAt).toLocaleString()}
          </div>
          {status.resolvedAt ? <div className="text-muted">Resolved {new Date(status.resolvedAt).toLocaleString()}</div> : null}
        </Card>
      ) : null}
    </Container>
  );
}
