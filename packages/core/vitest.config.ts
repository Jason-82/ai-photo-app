import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    // Integration tests share one Postgres database.
    fileParallelism: false,
    env: {
      NODE_ENV: "test",
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://app:app@localhost:5432/app_test",
      STORAGE_LOCAL_DIR: ".data/test-storage",
      MOCK_LATENCY_MS: "5",
      APP_URL: "http://localhost:3000",
      // Production makes 12 pictures per batch; the integration tests keep 6 to stay quick.
      CANDIDATES_PER_BATCH: "6",
    },
  },
});
