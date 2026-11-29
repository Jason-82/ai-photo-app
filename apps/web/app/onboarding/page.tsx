import { onboardingStep } from "@app/core/users";
import { redirect } from "next/navigation";
import { requireSignedIn } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function OnboardingRouter() {
  const user = await requireSignedIn();
  const step = await onboardingStep(user);
  if (step === "done" && user.status === "active") redirect("/create");
  redirect(`/onboarding/${step === "done" ? "verify" : step}`);
}
