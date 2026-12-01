import {
  COMPANION_AGES,
  COMPANION_BACKGROUNDS,
  COMPANION_GENDERS,
  COMPANION_MOODS,
  MAX_COMPANIONS,
  OUTFITS,
} from "@app/core/content/prompt-template";
import { getDb } from "@app/core/db/client";
import { presets } from "@app/core/db/schema";
import { env } from "@app/core/env";
import { comparePlan } from "@app/core/models/catalog";
import { MAX_PHOTOS_PER_REQUEST } from "@app/core/pipeline/limits";
import { listUploads } from "@app/core/pipeline/uploads";
import { getStorage } from "@app/core/storage";
import { asc, eq } from "drizzle-orm";
import { Container } from "@/components/ui";
import { requireActiveUser } from "@/lib/session";
import { CreateWizard } from "./create-wizard";

export const dynamic = "force-dynamic";
export const metadata = { title: "Create" };

export default async function CreatePage({ searchParams }: { searchParams: Promise<{ preset?: string }> }) {
  const user = await requireActiveUser();
  const [list, ups] = await Promise.all([
    getDb().select().from(presets).where(eq(presets.active, true)).orderBy(asc(presets.sortOrder)),
    listUploads(user.id),
  ]);
  const storage = getStorage();
  const uploads = await Promise.all(
    ups.map(async (u) => ({
      id: u.id,
      cutoutStatus: u.cutoutStatus,
      otherFaces: u.otherFaceCount,
      url: await storage.signedUrl(u.referenceKey ?? u.imageKey),
    })),
  );
  return (
    <Container>
      <CreateWizard
        credits={user.credits}
        cost={env().REQUEST_CREDIT_COST}
        initialPreset={(await searchParams).preset ?? null}
        presets={list.map(({ id, name, description, gradient, tags }) => ({ id, name, description, gradient, tags }))}
        uploads={uploads}
        maxPhotos={MAX_PHOTOS_PER_REQUEST}
        versions={{ made: env().CANDIDATES_PER_BATCH, shown: env().RESULTS_PER_REQUEST }}
        compare={user.role === "admin" ? comparePlan(env().CANDIDATES_PER_BATCH) : null}
        options={{
          ages: [...COMPANION_AGES],
          genders: [...COMPANION_GENDERS],
          backgrounds: [...COMPANION_BACKGROUNDS],
          moods: [...COMPANION_MOODS],
          outfits: Object.entries(OUTFITS).map(([value, label]) => ({ value, label })),
          maxCompanions: MAX_COMPANIONS,
        }}
      />
    </Container>
  );
}
