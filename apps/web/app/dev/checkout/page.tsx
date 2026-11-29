import { getDb } from "@app/core/db/client";
import { creditPacks } from "@app/core/db/schema";
import { getPayments } from "@app/core/payments";
import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { Card, Container, Notice, PageTitle } from "@/components/ui";
import { requireSignedIn } from "@/lib/session";
import { PayButton } from "./pay-button";

export const dynamic = "force-dynamic";

export default async function DevCheckout({ searchParams }: { searchParams: Promise<{ pack?: string; session?: string; sig?: string }> }) {
  if (getPayments().provider !== "mock") notFound();
  await requireSignedIn();
  const sp = await searchParams;
  const [pack] = sp.pack ? await getDb().select().from(creditPacks).where(eq(creditPacks.id, sp.pack)) : [];
  if (!pack || !sp.session || !sp.sig) notFound();
  return (
    <Container>
      <PageTitle>Test checkout</PageTitle>
      <Notice tone="warn" className="mb-4">
        Development payments: no money moves. With PAYMENTS_DRIVER=stripe this step is Stripe Checkout.
      </Notice>
      <Card className="space-y-3">
        <div className="text-lg font-semibold">
          {pack.credits} credits · ${(pack.priceCents / 100).toFixed(2)}
        </div>
        <PayButton pack={pack.id} session={sp.session} sig={sp.sig} />
      </Card>
    </Container>
  );
}
