import { Container } from "@/components/ui";
import { RateClient } from "./rate-client";

export const metadata = { title: "Rate photos", robots: { index: false } };

export default async function RatePage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const token = (await searchParams).token ?? "";
  return (
    <Container>
      <RateClient token={token} />
    </Container>
  );
}
