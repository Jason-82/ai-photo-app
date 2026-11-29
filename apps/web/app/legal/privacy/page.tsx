import { storageProcessors } from "@app/core/content/consent";
import { env } from "@app/core/env";
import { LegalPage } from "@/components/legal";

export const metadata = { title: "Privacy" };

export default function Privacy() {
  const app = env().APP_NAME;
  const processors = storageProcessors();
  const awsStores = processors.some((p) => p.name === "Amazon Web Services");
  return (
    <LegalPage title="Privacy policy" updated="November 29, 2026">
      <p>This policy covers what {app} collects, why, who we share it with and how long we keep it.</p>
      <h2>What we collect</h2>
      <ul>
        <li>Account: your email address and how you sign in.</li>
        <li>Face data: see the biometric data policy.</li>
        <li>Photos you upload and the images we generate for you.</li>
        <li>What you type to describe scenes and changes.</li>
        <li>Purchases (handled by Stripe; we never see your card number).</li>
      </ul>
      <h2>Who processes it</h2>
      <ul>
        <li>Amazon Web Services: {awsStores ? "storage, face checks and moderation" : "face checks and moderation"}.</li>
        {processors
          .filter((p) => p.name !== "Amazon Web Services")
          .map((p) => (
            <li key={p.name}>
              {p.name}, which {p.role}.
            </li>
          ))}
        <li>
          Image-model providers: your photos (with other people's faces blurred) and scene text, to generate images. We use providers whose
          terms do not allow training on our users' images.
        </li>
        <li>Anthropic: scene text and generated images, to write scene prompts and check quality.</li>
        <li>Stripe for payments, and an email provider for sign-in links.</li>
      </ul>
      <p>We don't sell personal information or use your images to train models.</p>
      <h2>How long we keep it</h2>
      <p>
        Uploads: until you delete them or 12 months without activity. Results: until you delete them or your account. Rejected uploads and
        unused generated images: 24 hours. Deleted accounts are removed within 30 days and backups rotate out within 35 days.
      </p>
      <h2>Your rights</h2>
      <p>You can download a copy of your data and delete your account in Settings at any time.</p>
    </LegalPage>
  );
}
