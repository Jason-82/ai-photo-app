import { ledgerFor } from "@app/core/credits/ledger";
import { getDb } from "@app/core/db/client";
import { creditPacks } from "@app/core/db/schema";
import { asc, eq } from "drizzle-orm";
import { Card, Container, Notice, PageTitle } from "@/components/ui";
import { requireSignedIn } from "@/lib/session";
import { BuyButton } from "./buy-button";

export const dynamic = "force-dynamic";
export const metadata = { title: "Credits" };

const REASONS: Record<string, string> = {
  trial: "Free trial",
  purchase: "Purchase",
  request: "Photo",
  refine: "Refinement",
  refund: "Refund",
  admin_adjust: "Adjustment",
  chargeback: "Payment refunded",
};

export default async function CreditsPage({ searchParams }: { searchParams: Promise<{ purchase?: string }> }) {
  const user = await requireSignedIn();
  const purchase = (await searchParams).purchase;
  const [packs, ledger] = await Promise.all([
    getDb().select().from(creditPacks).where(eq(creditPacks.active, true)).orderBy(asc(creditPacks.sortOrder)),
    ledgerFor(user.id, 30),
  ]);
  return (
    <Container>
      <PageTitle sub="One credit makes one photo request (4 results) or one refinement.">Credits</PageTitle>
      {purchase === "success" ? (
        <Notice tone="ok" className="mb-4">
          Thanks! Your credits will appear in a moment.
        </Notice>
      ) : null}
      {purchase === "cancelled" ? <Notice className="mb-4">Checkout cancelled.</Notice> : null}
      <Card className="mb-4 flex items-baseline justify-between">
        <span className="text-muted">Balance</span>
        <span className="text-3xl font-semibold tabular-nums">{user.credits}</span>
      </Card>
      <div className="grid gap-2.5">
        {packs.map((p) => (
          <Card key={p.id} className="flex items-center justify-between gap-3 p-4">
            <div>
              <div className="font-medium">
                {p.credits} credits{" "}
                {p.badge ? <span className="ml-1 rounded-full bg-accent-soft px-2 py-0.5 text-xs text-accent">{p.badge}</span> : null}
              </div>
              <div className="text-sm text-muted">
                ${(p.priceCents / 100).toFixed(2)} · ${(p.priceCents / 100 / p.credits).toFixed(2)} per photo set
              </div>
            </div>
            <BuyButton packId={p.id} />
          </Card>
        ))}
      </div>
      <h2 className="mb-2 mt-8 font-semibold">History</h2>
      <Card className="divide-y divide-line p-0">
        {ledger.length === 0 ? <div className="p-4 text-sm text-muted">No activity yet.</div> : null}
        {ledger.map((l) => (
          <div key={l.id} className="flex justify-between px-4 py-2.5 text-sm">
            <span>
              {REASONS[l.reason] ?? l.reason} <span className="text-muted">· {l.createdAt.toLocaleDateString()}</span>
            </span>
            <span className={l.delta > 0 ? "text-ok tabular-nums" : "tabular-nums"}>{l.delta > 0 ? `+${l.delta}` : l.delta}</span>
          </div>
        ))}
      </Card>
    </Container>
  );
}
