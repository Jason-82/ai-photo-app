import { env } from "@app/core/env";
import Link from "next/link";
import { Card, Container, PageTitle } from "@/components/ui";
import { TakedownForm } from "./takedown-form";

export const metadata = { title: "Report an image" };

export default function TakedownPage() {
  return (
    <Container>
      <PageTitle sub="No account needed. We review every request and act within 48 hours.">Report an image</PageTitle>
      <Card>
        <TakedownForm siteKey={env().TURNSTILE_SITE_KEY ?? null} />
      </Card>
      <p className="mt-4 text-sm text-muted">
        Already sent one?{" "}
        <Link href="/takedown/status" className="underline">
          Check its status
        </Link>
        .
      </p>
    </Container>
  );
}
