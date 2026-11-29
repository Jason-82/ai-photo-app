import { env } from "@app/core/env";
import { currentVerification, hasConsent } from "@app/core/users";
import { redirect } from "next/navigation";
import { OnboardingSteps } from "@/components/steps";
import { Card, Container, Notice, PageTitle } from "@/components/ui";
import { requireSignedIn } from "@/lib/session";
import { VerifyClient } from "./verify-client";

export const dynamic = "force-dynamic";
export const metadata = { title: "Selfie check" };

export default async function VerifyPage({ searchParams }: { searchParams: Promise<{ again?: string }> }) {
  const user = await requireSignedIn();
  if (!user.ageConfirmedAt) redirect("/onboarding/age");
  if (!(await hasConsent(user.id, "biometric"))) redirect("/onboarding/consent");
  const again = (await searchParams).again === "1";
  if (!again && (await currentVerification(user.id)) && user.status === "active") redirect("/create");
  const provider = env().LIVENESS_DRIVER;
  return (
    <Container>
      {!again ? <OnboardingSteps current={3} /> : null}
      <PageTitle sub="A quick live selfie. It becomes your identity reference, so only photos of you can be used.">
        {again ? "Redo your selfie check" : "Selfie check"}
      </PageTitle>
      <Card>
        <VerifyClient provider={provider} />
      </Card>
      {provider === "mock" ? (
        <Notice className="mt-4">
          Development mode: there's no real liveness check. Any clear photo of a face works. In production this uses Amazon Rekognition Face
          Liveness.
        </Notice>
      ) : null}
    </Container>
  );
}
