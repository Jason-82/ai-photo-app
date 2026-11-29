import path from "node:path";
import type { NextConfig } from "next";

// The monorepo root: server bundles need files from packages/core and from
// node_modules/.pnpm, both outside this folder (Vercel's Root Directory).
const root = path.join(import.meta.dirname, "../..");

const config: NextConfig = {
  // The shared core package ships TypeScript source.
  transpilePackages: ["@app/core"],
  outputFileTracingRoot: root,
  turbopack: { root },
  // Native modules and heavy server SDKs stay out of the bundle.
  serverExternalPackages: [
    "sharp",
    "@contentauth/c2pa-node",
    "pg",
    "pg-boss",
    "@peculiar/x509",
    "reflect-metadata",
    "@aws-sdk/client-rekognition",
    "@aws-sdk/client-s3",
    "@aws-sdk/s3-request-presigner",
  ],
  poweredByHeader: false,
  experimental: {
    serverActions: { bodySizeLimit: "16mb" },
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default config;
