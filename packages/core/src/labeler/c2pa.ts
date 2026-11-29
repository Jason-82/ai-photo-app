import { readFile } from "node:fs/promises";
import { Builder, LocalSigner, Reader } from "@contentauth/c2pa-node";
import { dataPath, env, isDev, rootPath } from "../env";
import { pemFromEnv } from "../pem";
import { ensureDevCertificates } from "./dev-certs";

export const APP_VERSION = "0.1.0";
/** Custom assertion carrying an opaque result reference, so a takedown request can find the image. */
export const RESULT_ASSERTION = "com.elsewhere.result";

const TRAINED = "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia";
const COMPOSITE = "http://cv.iptc.org/newscodes/digitalsourcetype/compositeWithTrainedAlgorithmicMedia";

type SignerCreds = { chainPem: Buffer; keyPem: Buffer };
let creds: Promise<SignerCreds> | undefined;

async function loadCreds(): Promise<SignerCreds> {
  const e = env();
  // As text in environment variables (Vercel), or as files.
  if (e.C2PA_CERT_PEM && e.C2PA_KEY_PEM) {
    return { chainPem: Buffer.from(pemFromEnv(e.C2PA_CERT_PEM)), keyPem: Buffer.from(pemFromEnv(e.C2PA_KEY_PEM)) };
  }
  if (e.C2PA_CERT_FILE && e.C2PA_KEY_FILE) {
    return { chainPem: await readFile(rootPath(e.C2PA_CERT_FILE)), keyPem: await readFile(rootPath(e.C2PA_KEY_FILE)) };
  }
  if (!isDev() && !e.C2PA_DEV_CERTS)
    throw new Error("A C2PA signing certificate is required in production: set C2PA_CERT_PEM and C2PA_KEY_PEM");
  const dev = await ensureDevCertificates(dataPath("c2pa"));
  return { chainPem: Buffer.from(dev.chainPem), keyPem: Buffer.from(dev.keyPem) };
}

function signer(c: SignerCreds) {
  return LocalSigner.newSigner(c.chainPem, c.keyPem, env().C2PA_ALG, env().C2PA_TSA_URL);
}

export type LabelInput = {
  image: Buffer;
  mimeType: "image/jpeg";
  resultRef: string;
  /** "exact" keeps the user's real pixels (a composite); "reimagine" redraws them. */
  mode: "exact" | "reimagine";
  modelLabel: string;
  when?: Date;
  /** Provider output carrying its own Content Credentials, kept as an ingredient. */
  providerAsset?: { data: Buffer; mimeType: string };
  visibleMark?: boolean;
};

/**
 * Embed signed C2PA Content Credentials saying the image was made with AI,
 * by this app, on this date. Returns the labeled file and the manifest label.
 */
export async function labelImage(input: LabelInput): Promise<{ data: Buffer; manifestLabel: string | undefined }> {
  creds ??= loadCreds();
  const c = await creds;
  const appName = env().APP_NAME;
  const when = (input.when ?? new Date()).toISOString();
  const actions: Record<string, unknown>[] = [
    {
      action: "c2pa.created",
      digitalSourceType: input.mode === "exact" ? COMPOSITE : TRAINED,
      softwareAgent: { name: appName, version: APP_VERSION },
      when,
      description:
        input.mode === "exact"
          ? "The person is from the user's own photo; the scene was generated with AI."
          : "Generated with AI from the user's own reference photos.",
      parameters: { model: input.modelLabel },
    },
  ];
  if (input.visibleMark)
    actions.push({
      action: "c2pa.edited",
      when,
      softwareAgent: { name: appName, version: APP_VERSION },
      description: "Added a visible AI label.",
    });

  const builder = await Builder.withJsonAsync({
    claim_generator_info: [{ name: appName, version: APP_VERSION }],
    title: `${appName.toLowerCase().replace(/\s+/g, "-")}-${input.resultRef}.jpg`,
    format: input.mimeType,
    assertions: [],
  } as never);
  builder.addAssertion("c2pa.actions", { actions }, "Cbor");
  builder.addAssertion(RESULT_ASSERTION, JSON.stringify({ ref: input.resultRef, app: appName }), "Json");
  if (input.providerAsset) {
    try {
      const reader = await Reader.fromAsset({ buffer: input.providerAsset.data, mimeType: input.providerAsset.mimeType });
      if (reader) {
        await builder.addIngredient(JSON.stringify({ title: "model output", relationship: "componentOf" }), {
          buffer: input.providerAsset.data,
          mimeType: input.providerAsset.mimeType,
        });
      }
    } catch {
      // No readable provider manifest; nothing to carry forward.
    }
  }
  const dest: { buffer: Buffer | null } = { buffer: null };
  builder.sign(signer(c), { buffer: input.image, mimeType: input.mimeType }, dest);
  if (!dest.buffer) throw new Error("C2PA signing produced no output");
  const check = await readLabel(dest.buffer, input.mimeType);
  return { data: dest.buffer, manifestLabel: check.manifestLabel };
}

export type LabelReport = {
  present: boolean;
  manifestLabel?: string;
  resultRef?: string;
  /** Validation codes other than the expected dev-certificate trust warning. */
  errors: string[];
  trusted: boolean;
  aiGenerated: boolean;
};

const BENIGN = new Set(["signingCredential.untrusted", "signingCredential.ocsp.skipped", "timeStamp.untrusted"]);

/** Read and validate Content Credentials (the same library the open-source c2patool uses). */
export async function readLabel(image: Buffer, mimeType?: string): Promise<LabelReport> {
  let reader: Reader | null = null;
  try {
    reader = await Reader.fromAsset({ buffer: image, mimeType });
  } catch {
    reader = null;
  }
  if (!reader) return { present: false, errors: [], trusted: false, aiGenerated: false };
  const store = reader.json() as unknown as {
    active_manifest?: string;
    validation_status?: { code: string }[];
    manifests?: Record<string, { assertions?: { label: string; data: unknown }[] }>;
  };
  const codes = (store.validation_status ?? []).map((s) => s.code);
  const active = store.active_manifest ? store.manifests?.[store.active_manifest] : undefined;
  const ref = active?.assertions?.find((a) => a.label === RESULT_ASSERTION || a.label.startsWith(`${RESULT_ASSERTION}.`))?.data as
    | { ref?: string }
    | undefined;
  const actionsAssertion = active?.assertions?.find((a) => a.label.startsWith("c2pa.actions"))?.data as
    | { actions?: { digitalSourceType?: string }[] }
    | undefined;
  const aiGenerated = Boolean(actionsAssertion?.actions?.some((a) => a.digitalSourceType === TRAINED || a.digitalSourceType === COMPOSITE));
  return {
    present: true,
    manifestLabel: store.active_manifest,
    resultRef: ref?.ref,
    errors: codes.filter((c) => !BENIGN.has(c) && !c.endsWith(".validated") && !c.endsWith(".match") && !c.endsWith(".trusted")),
    trusted: !codes.includes("signingCredential.untrusted"),
    aiGenerated,
  };
}
