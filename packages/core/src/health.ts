import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { Builder } from "@contentauth/c2pa-node";
import sharp from "sharp";

/**
 * Prove the native image and Content Credentials libraries load and run on
 * this host. Builder.withJsonAsync has to load c2pa-node's binary, and any
 * failure (a missing file, or a C++ runtime too old for it) is thrown here
 * rather than swallowed.
 */
export async function checkNativeLibraries(): Promise<void> {
  await sharp({ create: { width: 2, height: 2, channels: 3, background: "#000" } })
    .png()
    .toBuffer();
  await Builder.withJsonAsync({ claim_generator_info: [{ name: "health-check", version: "1" }] } as never);
}

/**
 * The newest libstdc++ symbol version c2pa-node's Linux binary needs (29 means
 * GLIBCXX_3.4.29), or undefined for a non-Linux build. Vercel's functions run
 * on Amazon Linux 2023, whose GCC 11 runtime stops at 3.4.29, so newer
 * releases (0.9.9 and later, built with GCC 12+) fail to load there.
 */
export async function c2paBinaryGlibcxx(): Promise<number | undefined> {
  const require = createRequire(import.meta.url);
  const pkgDir = require.resolve("@contentauth/c2pa-node/package.json").replace(/package\.json$/, "");
  const bin = await readFile(/*turbopackIgnore: true*/ `${pkgDir}dist/index.node`);
  if (bin.subarray(0, 4).toString("latin1") !== "\x7fELF") return undefined;
  const versions = [...bin.toString("latin1").matchAll(/GLIBCXX_3\.4\.(\d+)/g)].map((m) => Number(m[1]));
  return versions.length ? Math.max(...versions) : 0;
}
