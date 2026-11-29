import { listFlags } from "@app/core/admin";
import Link from "next/link";
import { Badge, Card, cx } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function FlagQueue({ searchParams }: { searchParams: Promise<{ status?: "open" | "cleared" | "actioned" }> }) {
  const status = (await searchParams).status ?? "open";
  const rows = await listFlags(status);
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Flagged images</h1>
      <p className="text-sm text-muted">
        Automatic flags (failed safety checks, refused prompts, possible minors at signup), user reports and takedown removals. Images of
        failed candidates are deleted after 24 hours, so review promptly. Every image view is audit-logged.
      </p>
      <div className="flex gap-1.5 text-sm">
        {(["open", "actioned", "cleared"] as const).map((s) => (
          <Link
            key={s}
            href={`/admin/flags?status=${s}`}
            className={cx("rounded-full border px-3 py-1", s === status ? "border-accent bg-accent-soft text-accent" : "border-line")}
          >
            {s}
          </Link>
        ))}
      </div>
      <Card className="divide-y divide-line p-0">
        {rows.map((f) => (
          <Link key={f.id} href={`/admin/flags/${f.id}`} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm hover:bg-bg">
            <Badge tone={f.reason.includes("minor") || f.reason.includes("safety") ? "danger" : "warn"}>{f.reason}</Badge>
            <span>{f.objectType}</span>
            <span className="text-muted">{f.source}</span>
            <span className="ml-auto text-muted">{f.createdAt.toLocaleString()}</span>
          </Link>
        ))}
        {rows.length === 0 ? <div className="px-4 py-3 text-sm text-muted">Nothing here.</div> : null}
      </Card>
    </div>
  );
}
