import { flagImages } from "@app/core/admin";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminAction } from "@/components/admin-action";
import { Badge, Card } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function FlagDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await flagImages(id).catch(() => null);
  if (!data) notFound();
  const { flag, images } = data;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">Flag</h1>
        <Badge tone="warn">{flag.reason}</Badge>
        <Badge>{flag.status}</Badge>
      </div>
      <Card className="space-y-1 text-sm">
        <div>
          {flag.objectType} {flag.objectId} · {flag.source} · {flag.createdAt.toLocaleString()}
        </div>
        {flag.userId ? (
          <Link className="text-accent underline" href={`/admin/users/${flag.userId}`}>
            View user
          </Link>
        ) : null}
        {flag.details ? (
          <pre className="mt-2 overflow-x-auto rounded-lg bg-bg p-3 text-xs">{JSON.stringify(flag.details, null, 2)}</pre>
        ) : null}
      </Card>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {images.map((img) => (
          <Card key={img.id} className="p-2 text-xs">
            {img.available ? (
              // biome-ignore lint/performance/noImgElement: audit-logged admin image route
              <img src={`/api/admin/images/${img.kind}/${img.id}`} alt="" className="aspect-[4/5] w-full rounded-lg object-cover" />
            ) : (
              <div className="flex aspect-[4/5] items-center justify-center rounded-lg bg-line text-center text-muted">
                deleted under retention
              </div>
            )}
            <div className="mt-1.5 flex flex-wrap gap-1">
              {img.reasons.map((r) => (
                <span key={r} className="rounded bg-line px-1.5">
                  {r}
                </span>
              ))}
            </div>
          </Card>
        ))}
      </div>
      {flag.status === "open" ? (
        <Card className="space-y-3">
          <AdminAction
            endpoint={`/api/admin/flags/${flag.id}`}
            body={{ outcome: "cleared" }}
            label="Clear (no problem)"
            noteField={{ name: "note", placeholder: "Note (optional)" }}
          />
          <AdminAction
            endpoint={`/api/admin/flags/${flag.id}`}
            body={{ outcome: "actioned" }}
            label="Mark actioned"
            variant="danger"
            noteField={{ name: "note", placeholder: "What you did" }}
          />
        </Card>
      ) : (
        <p className="text-sm text-muted">
          Reviewed {flag.reviewedAt?.toLocaleString()}. {flag.reviewNote}
        </p>
      )}
    </div>
  );
}
