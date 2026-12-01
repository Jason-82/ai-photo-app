import { getDb } from "@app/core/db/client";
import { presets } from "@app/core/db/schema";
import { env } from "@app/core/env";
import { MAX_PHOTOS_PER_REQUEST } from "@app/core/pipeline/requests";
import { asc, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { ButtonLink, Card, Container, PresetSwatch } from "@/components/ui";
import { currentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function Home() {
  const user = await currentUser();
  if (user?.status === "active") redirect("/create");
  if (user) redirect("/onboarding");
  const list = await getDb().select().from(presets).where(eq(presets.active, true)).orderBy(asc(presets.sortOrder)).limit(8);
  const app = env().APP_NAME;
  return (
    <Container wide>
      <section className="grid items-center gap-10 py-6 md:grid-cols-2 md:py-14">
        <div>
          <h1 className="text-4xl font-semibold leading-tight tracking-tight sm:text-5xl">You, somewhere else.</h1>
          <p className="mt-4 max-w-md text-lg text-muted">
            Upload a photo of yourself, pick a place, and get four realistic photos of you there, with AI friends if you like. Every result
            is checked to still look like you.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <ButtonLink href="/sign-in">Get started free</ButtonLink>
            <ButtonLink href="#how" variant="secondary">
              How it works
            </ButtonLink>
          </div>
          <p className="mt-3 text-sm text-muted">2 free creations after a one-time selfie check. Adults 18+ only.</p>
        </div>
        <div className="grid grid-cols-4 gap-2 sm:gap-3">
          {list.map((p, i) => (
            <div key={p.id} className={i % 3 === 0 ? "col-span-2 row-span-2" : ""}>
              <PresetSwatch gradient={p.gradient} className={i % 3 === 0 ? "aspect-square" : "aspect-[4/5]"} />
              <div className="mt-1 truncate text-xs text-muted">{p.name}</div>
            </div>
          ))}
        </div>
      </section>

      <section id="how" className="grid gap-4 py-8 md:grid-cols-3">
        {[
          [
            "1 · Upload you",
            `Up to ${MAX_PHOTOS_PER_REQUEST} photos of yourself. We check each one against your verified selfie, so only you can be put in a scene.`,
          ],
          [
            "2 · Pick a place",
            "Choose a curated scene or describe your own. Add up to six AI companions, all adults who aren't real people.",
          ],
          [
            "3 · Get four photos",
            `We make six, check every one for likeness, quality and safety, and show you the best four. Refine with words like "make it sunset".`,
          ],
        ].map(([t, d]) => (
          <Card key={t}>
            <h2 className="font-semibold">{t}</h2>
            <p className="mt-2 text-[15px] text-muted">{d}</p>
          </Card>
        ))}
      </section>

      <section className="py-8">
        <Card className="bg-accent-soft">
          <h2 className="text-lg font-semibold">Built for trust</h2>
          <ul className="mt-3 grid gap-2 text-[15px] sm:grid-cols-2">
            <li>• Only verified photos of you. No friends, partners or celebrities.</li>
            {env().CONTENT_CREDENTIALS === "on" ? (
              <li>• Every download carries Content Credentials that say it was made with AI.</li>
            ) : null}
            <li>• No nudity, no children, no real public figures, ever.</li>
            <li>• Anyone can report an image, and we act within 48 hours.</li>
          </ul>
        </Card>
      </section>
      <p className="text-center text-sm text-muted">
        {app} is in beta.{" "}
        <a className="underline" href="/takedown">
          Report an image
        </a>
      </p>
    </Container>
  );
}
