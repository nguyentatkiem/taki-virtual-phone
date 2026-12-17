import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@taki/contracts": path.resolve(__dirname, "packages/contracts/src/index.ts"),
      "@taki/providers": path.resolve(__dirname, "packages/providers/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    testTimeout: 15000,
    include: ["tests/**/*.test.ts"],
    server: {
      deps: {
        external: ["node:sqlite"],
      },
    },
  },
});
