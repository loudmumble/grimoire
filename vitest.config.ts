import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
  test: {
    environment: "node",
    globals: true,
    include: ["src/**/__tests__/**/*.test.ts", "src/**/__tests__/**/*.test.tsx", "electron/**/__tests__/**/*.test.ts"],
    exclude: process.env.PERF_EVAL === "1" ? [] : ["**/perfEval.test.ts"],
  },
});
