import { env } from "@app/core/env";
import { LegalPage } from "@/components/legal";

export const metadata = { title: "Terms" };

export default function Terms() {
  const app = env().APP_NAME;
  return (
    <LegalPage title="Terms of service" updated="November 29, 2026">
      <p>{app} makes AI-generated photos of you in places you choose. You must be 18 or older to use it.</p>
      <h2>Only you</h2>
      <ul>
        <li>You may only upload photos of yourself. Photos must match the selfie you verified at signup.</li>
        <li>You may not use {app} to create images of anyone else, including friends, partners, celebrities or public figures.</li>
      </ul>
      <h2>Not allowed</h2>
      <ul>
        <li>Nudity, lingerie, or sexual poses or content.</li>
        <li>Children.</li>
        <li>Real public figures, or anyone named in a request.</li>
        <li>Violence, weapons aimed at people, hate symbols, drug use.</li>
        <li>
          Fake documents or official settings (IDs, police, courtrooms, news events) and accident or damage scenes that could pass as
          evidence.
        </li>
      </ul>
      <h2>How you use the results</h2>
      <ul>
        <li>Every image is labeled as made with AI. Don't remove or hide the labels to mislead people.</li>
        <li>Don't use results to deceive, impersonate anyone, fabricate evidence, defraud anyone, or harass anyone.</li>
      </ul>
      <h2>Credits</h2>
      <p>
        A credit makes one photo request or one refinement. If none of the versions pass our checks, the credit is refunded automatically.
        Purchased credits don't expire.
      </p>
      <h2>Removal requests</h2>
      <p>Anyone can ask us to remove an image at /takedown. We act within 48 hours and may suspend accounts that break these terms.</p>
    </LegalPage>
  );
}
