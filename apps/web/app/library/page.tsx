import { getDb } from "@app/core/db/client";
import { results } from "@app/core/db/schema";
import { getStorage } from "@app/core/storage";
import { and, desc, eq, isNull } from "drizzle-orm";
import Link from "next/link";
import { ButtonLink, Container, cx, PageTitle } from "@/components/ui";
import { requireSignedIn } from "@/lib/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Library" };

export default async function LibraryPage({ searchParams }: { searchParams: Promise<{ favorites?: string }> }) {
  const user = await requireSignedIn();
  const fav = (await searchParams).favorites === "1";
  const rows = await getDb()
    .select()
    .from(results)
    .where(and(eq(results.userId, user.id), isNull(results.deletedAt), fav ? eq(results.favorited, true) : undefined))
    .orderBy(desc(results.createdAt))
    .limit(200);
  const storage = getStorage();
  const items = await Promise.all(rows.map(async (r) => ({ ...r, url: await storage.signedUrl(r.previewKey) })));
  return (
    <Container wide>
      <PageTitle sub="Your results stay here until you delete them.">Library</PageTitle>
      <div className="mb-4 flex gap-2 text-sm">
        <Link
          href="/library"
          className={cx("rounded-full border px-3 py-1", !fav ? "border-accent bg-accent-soft text-accent" : "border-line")}
        >
          All
        </Link>
        <Link
          href="/library?favorites=1"
          className={cx("rounded-full border px-3 py-1", fav ? "border-accent bg-accent-soft text-accent" : "border-line")}
        >
          Favorites
        </Link>
      </div>
      {items.length === 0 ? (
        <div className="py-12 text-center">
          <p className="mb-4 text-muted">{fav ? "No favorites yet." : "Nothing here yet."}</p>
          <ButtonLink href="/create">Make a photo</ButtonLink>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
          {items.map((r) => (
            <Link key={r.id} href={`/results/${r.id}`} className="relative block overflow-hidden rounded-xl border border-line">
              {/* biome-ignore lint/performance/noImgElement: signed private URLs */}
              <img src={r.url} alt="" className="aspect-[4/5] w-full object-cover" loading="lazy" />
              {r.favorited ? (
                <span className="absolute right-1.5 top-1.5 rounded-full bg-black/55 px-1.5 text-xs text-white">★</span>
              ) : null}
            </Link>
          ))}
        </div>
      )}
    </Container>
  );
}
