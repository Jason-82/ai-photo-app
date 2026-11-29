import { getRequestView } from "@app/core/pipeline/requests";
import { notFound } from "next/navigation";
import { Container } from "@/components/ui";
import { requireActiveUser } from "@/lib/session";
import { RequestClient } from "./request-client";

export const dynamic = "force-dynamic";
export const metadata = { title: "Your photos" };

export default async function RequestPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireActiveUser();
  const { id } = await params;
  const view = await getRequestView(user.id, id).catch(() => null);
  if (!view) notFound();
  return (
    <Container>
      <RequestClient initial={JSON.parse(JSON.stringify(view))} markDefault={user.visibleMarkDefault} credits={user.credits} />
    </Container>
  );
}
