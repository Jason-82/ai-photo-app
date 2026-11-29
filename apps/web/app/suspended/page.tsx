import { Card, Container, PageTitle } from "@/components/ui";
import { SignOutButton } from "../settings/settings-client";

export const metadata = { title: "Account suspended" };

export default function SuspendedPage() {
  return (
    <Container>
      <PageTitle>Your account is suspended</PageTitle>
      <Card className="space-y-4 text-[15px]">
        <p>Your account was suspended for breaking our rules. If you think this is a mistake, reply to any email from us.</p>
        <SignOutButton />
      </Card>
    </Container>
  );
}
