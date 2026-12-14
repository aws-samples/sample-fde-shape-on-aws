import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    maxWorkers: 4,
    exclude: [
      "**/.build/**",
      "**/.shape/**",
      "**/dist/**",
      "**/node_modules/**",
    ],
  },
});
