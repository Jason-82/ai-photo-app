import { getDb } from "@app/core/db/client";
import { takedownRequests } from "@app/core/db/schema";
import { openTakedowns } from "@app/core/takedown";
import { desc, inArray } from "drizzle-orm";
import Link from "next/link";
import { Badge, Card } from "@/components/ui";

export const dynamic = "force-dynamic";

function deadline(dueAt: Date) {
  const hours = (dueAt.getTime() - Date.now()) / 3600_000;
  if (hours < 0) return <Badge tone="danger">overdue {Math.abs(hours).toFixed(1)} h</Badge>;
  if (hours < 12) return <Badge tone="warn">{hours.toFixed(1)} h left</Badge>;
  return <Badge tone="ok">{hours.toFixed(0)} h left</Badge>;
}

export default async function TakedownQueue() {
  const open = await openTakedowns();
  const recent = await getDb()
    .select()
    .from(takedownRequests)
    .where(inArray(takedownRequests.status, ["removed", "rejected"]))
    .orderBy(desc(takedownRequests.resolvedAt))
    .limit(20);
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Takedown queue</h1>
      <p className="text-sm text-muted">
        Each request must be resolved within 48 hours of receipt. Removal deletes the image and known copies (including refinements made
        from it) and blocks its hash.
      </p>
      <Card className="overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="text-left text-muted">
            <tr>
              {["Number", "Deadline", "Status", "From", "Matched", "Received"].map((h) => (
                <th key={h} className="px-4 py-2 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {open.map((t) => (
              <tr key={t.id} className="border-t border-line">
                <td className="px-4 py-2">
                  <Link className="font-medium text-accent underline" href={`/admin/takedowns/${t.id}`}>
                    {t.number}
                  </Link>
                </td>
                <td className="px-4 py-2">{deadline(t.dueAt)}</td>
                <td className="px-4 py-2">{t.status}</td>
                <td className="px-4 py-2">
                  {t.requesterName} <span className="text-muted">({t.relationship})</span>
                </td>
                <td className="px-4 py-2">{t.matchedResultIds.length ? `${t.matchedResultIds.length} via ${t.matchMethod}` : "none"}</td>
                <td className="px-4 py-2 text-muted">{t.openedAt.toLocaleString()}</td>
              </tr>
            ))}
            {open.length === 0 ? (
              <tr>
                <td className="px-4 py-3 text-muted" colSpan={6}>
                  Queue is empty.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </Card>
      <div>
        <h2 className="mb-2 font-semibold">Recently resolved</h2>
        <ul className="space-y-1 text-sm">
          {recent.map((t) => (
            <li key={t.id}>
              <Link className="underline" href={`/admin/takedowns/${t.id}`}>
                {t.number}
              </Link>{" "}
              · {t.status} · {t.resolvedAt?.toLocaleString()} · {t.resolvedAt && t.resolvedAt <= t.dueAt ? "on time" : "late"}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
