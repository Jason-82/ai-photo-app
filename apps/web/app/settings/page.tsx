import { getDb } from "@app/core/db/client";
import { consents } from "@app/core/db/schema";
import { env } from "@app/core/env";
import { defaultPassMark, PASS_MARK_MAX, PASS_MARK_MIN } from "@app/core/pipeline/settings";
import { currentVerification } from "@app/core/users";
import { desc, eq } from "drizzle-orm";
import { ButtonLink, Card, Container, PageTitle } from "@/components/ui";
import { requireSignedIn } from "@/lib/session";
import { DeleteAccount, MarkToggle, PassMarkSetting, SignOutButton } from "./settings-client";

export const dynamic = "force-dynamic";
export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  const user = await requireSignedIn();
  const [ver, cons] = await Promise.all([
    currentVerification(user.id),
    getDb().select().from(consents).where(eq(consents.userId, user.id)).orderBy(desc(consents.acceptedAt)),
  ]);
  return (
    <Container>
      <PageTitle sub={user.email}>Settings</PageTitle>
      <div className="space-y-4">
        <Card className="space-y-2">
          <h2 className="font-semibold">Face match</h2>
          <PassMarkSetting
            initial={user.likenessThreshold}
            defaultMark={defaultPassMark()}
            min={PASS_MARK_MIN}
            max={PASS_MARK_MAX}
            simulated={env().FACE_DRIVER === "mock"}
          />
        </Card>
        <Card className="space-y-2">
          <h2 className="font-semibold">Downloads</h2>
          <MarkToggle initial={user.visibleMarkDefault} />
          {env().CONTENT_CREDENTIALS === "on" ? (
            <p className="text-xs text-muted">
              Content Credentials saying the image was made with AI are always embedded, whatever you choose here.
            </p>
          ) : null}
        </Card>
        <Card className="space-y-2">
          <h2 className="font-semibold">Selfie check</h2>
          <p className="text-sm text-muted">
            {ver?.verifiedAt ? `Verified ${ver.verifiedAt.toLocaleDateString()}.` : "Not verified."} Redo it if your appearance has changed
            and your photos stop matching.
          </p>
          <ButtonLink variant="secondary" href="/onboarding/verify?again=1">
            Redo selfie check
          </ButtonLink>
        </Card>
        <Card className="space-y-2">
          <h2 className="font-semibold">Your data</h2>
          <p className="text-sm text-muted">Consents on record:</p>
          <ul className="text-sm">
            {cons.map((c) => (
              <li key={c.id}>
                {c.type === "biometric" ? "Face-data consent" : c.type === "terms" ? "Terms" : c.type} · version {c.textVersion} ·{" "}
                {c.acceptedAt.toLocaleString()}
              </li>
            ))}
          </ul>
          <a href="/api/account/export" className="inline-block text-sm text-accent underline">
            Download a copy of my data
          </a>
          <p className="text-xs text-muted">
            Your selfie and face data are deleted after 12 months without activity. See the{" "}
            <a className="underline" href="/legal/biometric-policy">
              biometric data policy
            </a>
            .
          </p>
        </Card>
        <Card className="space-y-3">
          <h2 className="font-semibold text-danger">Delete account</h2>
          <p className="text-sm text-muted">
            Deletes your selfie, uploads and every result. This can't be undone. Backups rotate out within 35 days.
          </p>
          <DeleteAccount />
        </Card>
        <SignOutButton />
      </div>
    </Container>
  );
}
