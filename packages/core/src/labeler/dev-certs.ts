import "reflect-metadata";
import { webcrypto } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import * as x509 from "@peculiar/x509";

x509.cryptoProvider.set(webcrypto as never);

type CryptoKeyPair = webcrypto.CryptoKeyPair;

const ALG = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" } as const;

function toPem(der: ArrayBuffer, label: string): string {
  const b64 = Buffer.from(der)
    .toString("base64")
    .replace(/(.{64})/g, "$1\n");
  return `-----BEGIN ${label}-----\n${b64}\n-----END ${label}-----\n`;
}

/**
 * Development C2PA signing credentials: a throwaway root CA and an end-entity
 * signing certificate with the key usages C2PA validators require. Manifests
 * signed with these validate structurally but show as "untrusted signer";
 * production needs a certificate from a CA on the C2PA trust list.
 */
export async function ensureDevCertificates(dir: string): Promise<{ chainPem: string; keyPem: string }> {
  const chainFile = path.join(dir, "dev-chain.pem");
  const keyFile = path.join(dir, "dev-signer.key.pem");
  if (existsSync(chainFile) && existsSync(keyFile)) {
    return { chainPem: await readFile(chainFile, "utf8"), keyPem: await readFile(keyFile, "utf8") };
  }
  await mkdir(dir, { recursive: true });
  const now = new Date(Date.now() - 60_000);
  const rootKeys = await webcrypto.subtle.generateKey(ALG, true, ["sign", "verify"]);
  const root = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: "01",
    name: "CN=Dev C2PA Root CA, O=Local Development, C=US",
    notBefore: now,
    notAfter: new Date(now.getTime() + 5 * 365 * 86400_000),
    signingAlgorithm: ALG,
    keys: rootKeys as never,
    extensions: [
      new x509.BasicConstraintsExtension(true, 0, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true),
      await x509.SubjectKeyIdentifierExtension.create((rootKeys as CryptoKeyPair).publicKey as never),
    ],
  });
  const leafKeys = await webcrypto.subtle.generateKey(ALG, true, ["sign", "verify"]);
  const leaf = await x509.X509CertificateGenerator.create({
    serialNumber: "02",
    subject: "CN=Dev C2PA Signer, O=Local Development, C=US",
    issuer: root.subject,
    notBefore: now,
    notAfter: new Date(now.getTime() + 2 * 365 * 86400_000),
    signingAlgorithm: ALG,
    publicKey: (leafKeys as CryptoKeyPair).publicKey as never,
    signingKey: (rootKeys as CryptoKeyPair).privateKey as never,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      new x509.ExtendedKeyUsageExtension(["1.3.6.1.5.5.7.3.4", "1.3.6.1.5.5.7.3.36"], true),
      await x509.SubjectKeyIdentifierExtension.create((leafKeys as CryptoKeyPair).publicKey as never),
      await x509.AuthorityKeyIdentifierExtension.create(root, false),
    ],
  });
  const chainPem = `${leaf.toString("pem")}\n${root.toString("pem")}\n`;
  const pkcs8 = await webcrypto.subtle.exportKey("pkcs8", (leafKeys as CryptoKeyPair).privateKey);
  const keyPem = toPem(pkcs8, "PRIVATE KEY");
  await writeFile(chainFile, chainPem);
  await writeFile(keyFile, keyPem, { mode: 0o600 });
  return { chainPem, keyPem };
}
