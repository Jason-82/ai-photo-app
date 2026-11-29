// Starts a clean stack for end-to-end tests: reset the e2e database, then run
// the web app and the worker together. Playwright stops it when tests finish.
// With JOB_RUNNER=inline (as on Vercel) there is no worker: the web app runs
// jobs itself after each response.
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const shell = process.platform === "win32";

const reset = spawnSync("pnpm", ["--filter", "@app/core", "db:reset"], { cwd: root, stdio: "inherit", shell });
if (reset.status !== 0) process.exit(reset.status ?? 1);

const port = process.env.E2E_PORT ?? "3100";
const children = [spawn("pnpm", ["exec", "next", "dev", "--port", port], { cwd: path.join(root, "apps/web"), stdio: "inherit", shell })];
if (process.env.JOB_RUNNER !== "inline") {
  children.push(spawn("pnpm", ["exec", "tsx", "src/index.ts"], { cwd: path.join(root, "apps/worker"), stdio: "inherit", shell }));
}

const stop = () => {
  for (const c of children) c.kill("SIGTERM");
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
for (const c of children) c.on("exit", (code) => code && code !== 0 && stop());
