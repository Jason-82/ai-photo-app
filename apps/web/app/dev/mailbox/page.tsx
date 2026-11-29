import { getDb } from "@app/core/db/client";
import { devMailbox } from "@app/core/db/schema";
import { env } from "@app/core/env";
import { desc } from "drizzle-orm";
import { notFound } from "next/navigation";
import { Card, Container, PageTitle } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function DevMailbox() {
  if (env().EMAIL_DRIVER !== "dev" || env().NODE_ENV === "production") notFound();
  const mails = await getDb().select().from(devMailbox).orderBy(desc(devMailbox.createdAt)).limit(30);
  const linkify = (text: string) =>
    text.split(/(https?:\/\/\S+)/g).map((part, i) =>
      /^https?:\/\//.test(part) ? (
        <a key={i} href={part} className="break-all text-accent underline" data-testid="mail-link">
          {part}
        </a>
      ) : (
        <span key={i}>{part}</span>
      ),
    );
  return (
    <Container>
      <PageTitle sub="Development only. Emails sent with EMAIL_DRIVER=dev land here.">Dev mailbox</PageTitle>
      <div className="space-y-3">
        {mails.length === 0 ? <p className="text-muted">No mail yet.</p> : null}
        {mails.map((m) => (
          <Card key={m.id} className="space-y-1 text-sm">
            <div className="flex justify-between gap-2">
              <b>{m.subject}</b>
              <span className="text-muted">{m.createdAt.toLocaleTimeString()}</span>
            </div>
            <div className="text-muted">to {m.to}</div>
            <div className="whitespace-pre-wrap">{linkify(m.text)}</div>
          </Card>
        ))}
      </div>
    </Container>
  );
}
