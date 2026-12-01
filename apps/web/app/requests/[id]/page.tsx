import { candidateReview } from "@app/core/admin";
import { env } from "@app/core/env";
import { getRequestView } from "@app/core/pipeline/requests";
import { notFound } from "next/navigation";
import { Container } from "@/components/ui";
import { requireActiveUser } from "@/lib/session";
import { CandidateReview } from "./candidate-review";
import { RequestClient } from "./request-client";

export const dynamic = "force-dynamic";
export const metadata = { title: "Your photos" };

export default async function RequestPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireActiveUser();
  const { id } = await params;
  const view = await getRequestView(user.id, id).catch(() => null);
  if (!view) notFound();
  // Admins see each shown photo's face score and model right under it (the full panel is at the bottom).
  const review = user.role === "admin" ? await candidateReview(id) : null;
  const admin = review
    ? {
        pictures: review.candidates.length,
        checkedBy: review.checkedBy,
        byResult: Object.fromEntries(
          review.candidates.filter((c) => c.resultId).map((c) => [c.resultId!, { score: c.likenessScore, model: c.modelLabel }]),
        ),
      }
    : undefined;
  return (
    <Container>
      <RequestClient
        initial={JSON.parse(JSON.stringify(view))}
        markDefault={user.visibleMarkDefault}
        credits={user.credits}
        credentials={env().CONTENT_CREDENTIALS === "on"}
        versions={env().CANDIDATES_PER_BATCH}
        admin={admin}
      />
      {review ? <CandidateReview data={review} /> : null}
    </Container>
  );
}
