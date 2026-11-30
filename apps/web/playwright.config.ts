import { defineConfig, devices } from "@playwright/test";

const port = process.env.E2E_PORT ?? "3100";
export const E2E_DATABASE_URL = process.env.E2E_DATABASE_URL ?? "postgres://app:app@localhost:5432/app_e2e";

/** End-to-end tests run the whole stack (web + worker) with mock providers against a throwaway database. */
export default defineConfig({
  testDir: "./e2e",
  timeout: 180_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${port}`,
    trace: "off",
    launchOptions: {
      args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
      // Optional: a pre-installed Chromium instead of `npx playwright install chromium`.
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined,
    },
    permissions: ["camera"],
  },
  projects: [{ name: "mobile", use: { ...devices["Pixel 7"] } }],
  webServer: {
    command: "node e2e/start-servers.mjs",
    url: `http://localhost:${port}/legal/terms`,
    timeout: 240_000,
    reuseExistingServer: false,
    stdout: "ignore",
    stderr: "pipe",
    env: {
      E2E_PORT: port,
      DATABASE_URL: E2E_DATABASE_URL,
      APP_URL: `http://localhost:${port}`,
      STORAGE_LOCAL_DIR: ".data/e2e-storage",
      MOCK_LATENCY_MS: "60",
      MOCK_LIKENESS_FAIL_RATE: "0",
      MOCK_CLONE_RATE: "0",
      MOCK_CELEBRITY_RATE: "0",
      ADMIN_EMAILS: "",
      // Admins' requests use the models listed here (compare mode); everyone else's use PRIMARY_MODEL.
      COMPARE_MODELS: "mock",
      // JOB_RUNNER=inline runs jobs inside the web app, as on Vercel, with no worker.
      JOB_RUNNER: process.env.JOB_RUNNER ?? "queue",
    },
  },
});
