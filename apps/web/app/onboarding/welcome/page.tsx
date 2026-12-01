import { MAX_PHOTOS_PER_REQUEST } from "@app/core/pipeline/requests";
import { ButtonLink, Card, Container, PageTitle } from "@/components/ui";
import { requireActiveUser } from "@/lib/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Welcome" };

export default async function WelcomePage() {
  const user = await requireActiveUser();
  return (
    <Container>
      <PageTitle sub={`You're verified. You have ${user.credits} free creation${user.credits === 1 ? "" : "s"}.`}>You're in</PageTitle>
      <Card className="space-y-3 text-[15px]">
        <p className="font-medium">Tips for great results</p>
        <ul className="space-y-2 text-muted">
          <li>• Use clear, well-lit photos where your face is easy to see. Sunglasses and hats make matching harder.</li>
          <li>• Up to {MAX_PHOTOS_PER_REQUEST} photos of you, from different angles, help the most.</li>
          <li>
            • <b className="text-fg">Keep me exact</b> keeps your photo pixel for pixel and builds the scene around you.{" "}
            <b className="text-fg">Reimagine</b> can change your pose and outfit, with more risk it looks less like you.
          </li>
          <li>• Groups of more than four make each face small.</li>
          <li>• Every image is labeled as made with AI. Please don't use them to fool anyone.</li>
        </ul>
        <ButtonLink href="/create" block>
          Make my first photo
        </ButtonLink>
      </Card>
    </Container>
  );
}
