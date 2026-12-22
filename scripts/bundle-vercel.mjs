// Bundles src/vercel.ts into vercel-bundle/ for the Vercel Function (api/index.js).
// Unbundled, a cold start resolved and read hundreds of files across node_modules
// (about 2s, past App Insight's 1.5s "slow" mark); bundled it reads a handful.
//
// - The output sits one level below the root, so `../package.json` read by
//   src/app.ts (the version) still resolves to the root package.json.
// - Splitting keeps lazily imported code (the invoice PDF renderer) in its own
//   chunk, loaded on first use only.
// - Native or optional packages stay external; Vercel's file tracing ships them
//   from node_modules.
import { rm } from "node:fs/promises";
import { build } from "esbuild";

const OUT_DIR = "vercel-bundle";

await rm(OUT_DIR, { recursive: true, force: true });
await build({
  entryPoints: { index: "src/vercel.ts" },
  outdir: OUT_DIR,
  bundle: true,
  splitting: true,
  platform: "node",
  format: "esm",
  target: "node24",
  sourcemap: true,
  external: ["sharp", "@react-pdf/renderer", "pg-native"],
  // CommonJS dependencies call require() on Node built-ins; ESM output has none.
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
  logLevel: "warning",
});
