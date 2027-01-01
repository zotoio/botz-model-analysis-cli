import { defineConfig } from "tsdown";

/**
 * Runtime ships as ESM `.mjs` under bin/, src/, skills/, and hooks/. tsdown entry is reserved for a
 * future TypeScript CLI port; the build step validates types via `tsc --noEmit` today.
 */
export default defineConfig({
  entry: { "cli-stub": "src/cli-main.mjs" },
  format: "esm",
  platform: "node",
  target: "node22",
  outDir: "dist",
  clean: true,
  dts: false,
  sourcemap: false,
  fixedExtension: false,
  deps: { neverBundle: true },
});