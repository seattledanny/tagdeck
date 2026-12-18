import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Tauri plugins error when imported in Node — tests that need them
    // stub the modules explicitly via vi.mock.
  },
});
