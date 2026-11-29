import { redirect } from "next/navigation";
import { OnboardingSteps } from "@/components/steps";
import { Card, Container, PageTitle } from "@/components/ui";
import { requireSignedIn } from "@/lib/session";
import { AgeForm } from "./age-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Confirm your age" };

export default async function AgePage() {
  const user = await requireSignedIn();
  if (user.ageConfirmedAt) redirect("/onboarding/consent");
  return (
    <Container>
      <OnboardingSteps current={1} />
      <PageTitle sub="This app is for adults only.">Confirm you're 18 or older</PageTitle>
      <Card>
        <AgeForm />
      </Card>
    </Container>
  );
}
