import { env } from "@app/core/env";
import { redirect } from "next/navigation";
import { Card, Container, Notice, PageTitle } from "@/components/ui";
import { enabledProviders } from "@/lib/auth";
import { currentUser } from "@/lib/session";
import { SignInForm } from "./sign-in-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign in" };

export default async function SignInPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await currentUser();
  if (user) redirect(user.status === "active" ? "/create" : "/onboarding");
  const sp = await searchParams;
  const dev = env().EMAIL_DRIVER === "dev";
  return (
    <Container>
      <PageTitle sub="New here? Signing in creates your account.">Sign in</PageTitle>
      {sp.deleted ? (
        <Notice tone="ok" className="mb-4">
          Your account is being deleted.
        </Notice>
      ) : null}
      {sp.error ? (
        <Notice tone="danger" className="mb-4">
          Sign-in didn't work ({sp.error}). Try again.
        </Notice>
      ) : null}
      <Card>
        <SignInForm google={enabledProviders.google} apple={enabledProviders.apple} />
      </Card>
      {dev ? (
        <Notice className="mt-4">
          Development mode: sign-in emails go to the{" "}
          <a className="underline" href="/dev/mailbox">
            dev mailbox
          </a>
          .
        </Notice>
      ) : null}
    </Container>
  );
}
