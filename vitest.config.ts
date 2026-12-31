import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    testTimeout: 30_000,
    // Most integration tests launch several real Git/Node processes.
    maxWorkers: 2,
    include: ["tests/**/*.test.ts"],
  },
});
