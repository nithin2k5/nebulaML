import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Tests that need a page (*.test.js). The rules in src/lib have their own, faster ones (*.test.mjs, node --test).
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  esbuild: { loader: "jsx", jsx: "automatic", include: /src\/.*\.jsx?$/, exclude: [] },
  css: { postcss: {} },
  test: { environment: "jsdom", include: ["src/**/*.test.js"] },
});
