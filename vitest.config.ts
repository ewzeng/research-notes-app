import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["apps/*/test/**/*.test.ts", "packages/*/test/**/*.test.ts"],
    testTimeout: 10_000,
    coverage: { provider: "v8", reporter: ["text", "html"] }
  }
});
