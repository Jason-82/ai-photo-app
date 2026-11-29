import { getDb } from "@app/core/db/client";
import { requests, results } from "@app/core/db/schema";
import { getStorage } from "@app/core/storage";
import { and, eq, isNull } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Container } from "@/components/ui";
import { requireSignedIn } from "@/lib/session";
import { ResultActions } from "./result-actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Photo" };

export default async function ResultPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireSignedIn();
  const { id } = await params;
  const [r] = await getDb()
    .select()
    .from(results)
    .where(and(eq(results.id, id), eq(results.userId, user.id), isNull(results.deletedAt)));
  if (!r) notFound();
  const [req] = await getDb().select().from(requests).where(eq(requests.id, r.requestId));
  const url = await getStorage().signedUrl(r.previewKey);
  return (
    <Container>
      {/* biome-ignore lint/performance/noImgElement: signed private URLs */}
      <img src={url} alt="You in the generated scene" className="w-full rounded-2xl border border-line" />
      <div className="mt-2 flex justify-between text-xs text-muted">
        <span>
          {r.width}×{r.height} · {req?.mode === "exact" ? "Keep me exact" : "Reimagine"} · made {r.createdAt.toLocaleDateString()}
        </span>
        <Link className="underline" href={`/requests/${r.requestId}`}>
          All versions
        </Link>
      </div>
      <ResultActions id={r.id} favorited={r.favorited} markDefault={user.visibleMarkDefault} requestId={r.requestId} />
    </Container>
  );
}
