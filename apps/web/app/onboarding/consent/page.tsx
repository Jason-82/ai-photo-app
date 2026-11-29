import { BIOMETRIC_CONSENT_VERSION, biometricConsentText, termsSummaryText } from "@app/core/content/consent";
import { hasConsent } from "@app/core/users";
import { redirect } from "next/navigation";
import { OnboardingSteps } from "@/components/steps";
import { Card, Container, PageTitle } from "@/components/ui";
import { requireSignedIn } from "@/lib/session";
import { ConsentForm } from "./consent-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "How we use your face data" };

export default async function ConsentPage() {
  const user = await requireSignedIn();
  if (!user.ageConfirmedAt) redirect("/onboarding/age");
  if ((await hasConsent(user.id, "biometric")) && (await hasConsent(user.id, "terms"))) redirect("/onboarding/verify");
  return (
    <Container>
      <OnboardingSteps current={2} />
      <PageTitle sub="Please read this before the selfie check.">How we use your face data</PageTitle>
      <Card className="space-y-4">
        <section
          className="max-h-80 overflow-y-auto whitespace-pre-line rounded-xl bg-bg p-4 text-[14px] leading-relaxed"
          aria-label="Biometric consent notice"
        >
          {biometricConsentText()}
        </section>
        <div className="rounded-xl bg-bg p-4 text-[14px] leading-relaxed">
          <div className="mb-1 font-medium">The rules</div>
          {termsSummaryText()}
        </div>
        <ConsentForm version={BIOMETRIC_CONSENT_VERSION} />
      </Card>
    </Container>
  );
}
