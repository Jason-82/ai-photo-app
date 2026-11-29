import { getDb } from "@app/core/db/client";
import { results, takedownRequests } from "@app/core/db/schema";
import { audit } from "@app/core/events";
import { getStorage } from "@app/core/storage";
import { eq, inArray } from "drizzle-orm";
import { notFound } from "next/navigation";
import { AdminAction } from "@/components/admin-action";
import { Badge, Card } from "@/components/ui";
import { requireAdminPage } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function TakedownDetail({ params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdminPage();
  const { id } = await params;
  const [t] = await getDb().select().from(takedownRequests).where(eq(takedownRequests.id, id));
  if (!t) notFound();
  const matched = t.matchedResultIds.length ? await getDb().select().from(results).where(inArray(results.id, t.matchedResultIds)) : [];
  let evidenceUrl: string | null = null;
  if (t.evidenceKey) {
    evidenceUrl = await getStorage().signedUrl(t.evidenceKey, { expiresInSeconds: 120 });
    await audit(admin.id, "view_takedown_evidence", { type: "takedown", id: t.id });
  }
  const hoursLeft = (t.dueAt.getTime() - Date.now()) / 3600_000;
  const open = ["open", "in_review", "need_info"].includes(t.status);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{t.number}</h1>
        <Badge tone={open ? (hoursLeft < 0 ? "danger" : hoursLeft < 12 ? "warn" : "ok") : "neutral"}>
          {open ? (hoursLeft < 0 ? `overdue ${Math.abs(hoursLeft).toFixed(1)} h` : `${hoursLeft.toFixed(1)} h left`) : t.status}
        </Badge>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Card className="space-y-1.5 text-sm">
          <div>
            <b>From:</b> {t.requesterName} · {t.requesterContact} · {t.relationship}
          </div>
          <div>
            <b>Received:</b> {t.openedAt.toLocaleString()} · <b>Due:</b> {t.dueAt.toLocaleString()}
          </div>
          {t.imageRef ? (
            <div className="break-all">
              <b>Where:</b> {t.imageRef}
            </div>
          ) : null}
          <div className="whitespace-pre-wrap">
            <b>Description:</b> {t.description}
          </div>
          {t.resolutionNote ? (
            <div>
              <b>Note:</b> {t.resolutionNote}
            </div>
          ) : null}
        </Card>
        <Card>
          <div className="mb-2 text-sm font-medium">Evidence</div>
          {evidenceUrl ? (
            // biome-ignore lint/performance/noImgElement: signed private URL, audit-logged
            <img src={evidenceUrl} alt="Evidence" className="max-h-80 rounded-lg" />
          ) : (
            <p className="text-sm text-muted">No image sent.</p>
          )}
        </Card>
      </div>
      <Card>
        <div className="mb-2 text-sm font-medium">
          Matched results {t.matchMethod ? <span className="text-muted">(by {t.matchMethod})</span> : null}
        </div>
        <div className="grid grid-cols-3 gap-2 md:grid-cols-6">
          {matched.map((r) => (
            <div key={r.id} className="text-xs">
              {r.deletedAt ? (
                <div className="flex aspect-[4/5] items-center justify-center rounded-lg bg-line text-muted">removed</div>
              ) : (
                // biome-ignore lint/performance/noImgElement: audit-logged admin image route
                <img src={`/api/admin/images/result/${r.id}`} alt="" className="aspect-[4/5] w-full rounded-lg object-cover" />
              )}
              <div className="mt-1 truncate text-muted">{r.id.slice(0, 8)}</div>
            </div>
          ))}
          {matched.length === 0 ? (
            <p className="col-span-full text-sm text-muted">No automatic match. Ask for a copy of the image, or search by user in Users.</p>
          ) : null}
        </div>
      </Card>
      {open ? (
        <Card className="space-y-3">
          <div className="font-medium">Resolve</div>
          <AdminAction
            endpoint={`/api/admin/takedowns/${t.id}`}
            body={{ action: "remove", resultIds: t.matchedResultIds }}
            label="Remove matched images and copies"
            variant="danger"
            confirm="Delete these images, their copies and derived refinements, and block their hashes?"
            noteField={{ name: "note", placeholder: "Note to requester (optional)" }}
          />
          <AdminAction
            endpoint={`/api/admin/takedowns/${t.id}`}
            body={{ action: "need_info" }}
            label="Ask for more information"
            noteField={{ name: "note", placeholder: "What we need" }}
          />
          <AdminAction
            endpoint={`/api/admin/takedowns/${t.id}`}
            body={{ action: "reject" }}
            label="Close: no matching image"
            noteField={{ name: "note", placeholder: "Reason" }}
          />
          {t.status === "open" ? (
            <AdminAction endpoint={`/api/admin/takedowns/${t.id}`} body={{ action: "in_review" }} label="Mark in review" variant="ghost" />
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}
