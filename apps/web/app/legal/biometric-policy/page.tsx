import { storageProcessors } from "@app/core/content/consent";
import { env } from "@app/core/env";
import { LegalPage } from "@/components/legal";

export const metadata = { title: "Biometric data policy" };

/** The public written policy with a retention schedule that BIPA section 15(a) requires. */
export default function BiometricPolicy() {
  const app = env().APP_NAME;
  const processors = storageProcessors();
  const awsStores = processors.some((p) => p.name === "Amazon Web Services");
  const others = processors.filter((p) => p.name !== "Amazon Web Services");
  return (
    <LegalPage title="Biometric data retention and destruction policy" updated="November 29, 2026">
      <p>
        This policy explains how {app} collects, uses, stores and destroys biometric identifiers and biometric information ("face data"), as
        required by the Illinois Biometric Information Privacy Act (740 ILCS 14) and similar laws in other states.
      </p>
      <h2>What we collect and why</h2>
      <ul>
        <li>A live selfie taken at signup with a liveness check. It is your identity reference.</li>
        <li>
          Face geometry scans made on the fly by Amazon Web Services (our processor) when we compare your uploads and generated images with
          your selfie, and when we check generated images for look-alikes of public figures.
        </li>
        <li>The resulting similarity scores and face positions.</li>
      </ul>
      <p>
        The sole purpose is to make sure only you can create images of yourself and that results still look like you. We do not create or
        store face templates.
      </p>
      <h2>Retention schedule</h2>
      <table>
        <thead>
          <tr>
            <th>Data</th>
            <th>Destroyed</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Selfie and face data, including similarity scores</td>
            <td>
              On account deletion, or after 12 months without activity, whichever comes first; never later than 3 years after your last
              interaction
            </td>
          </tr>
          <tr>
            <td>Uploaded photos</td>
            <td>When you delete them, or after 12 months without activity</td>
          </tr>
          <tr>
            <td>Rejected uploads and unused generated images</td>
            <td>Within 24 hours</td>
          </tr>
          <tr>
            <td>Deleted accounts</td>
            <td>Removed within 30 days; backups rotate out within 35 days</td>
          </tr>
        </tbody>
      </table>
      <h2>Consent, sale and disclosure</h2>
      <ul>
        <li>
          We obtain your written consent (an electronic signature) before any face scan, and we keep a record of the version of the notice
          you accepted and when.
        </li>
        <li>We never sell, lease, trade or otherwise profit from face data.</li>
        <li>
          We disclose face data only to service providers that process it on our behalf under contract, or where the law requires it. They
          are Amazon Web Services, which runs the face checks{awsStores ? " and stores our files" : ""}
          {others.map((p) => `; ${p.name}, which ${p.role}`).join("")}.
        </li>
        <li>Face data is encrypted at rest and in transit, and staff access is logged.</li>
      </ul>
      <h2>Your choices</h2>
      <p>You can withdraw consent at any time by deleting your account in Settings, which destroys your face data as described above.</p>
    </LegalPage>
  );
}
