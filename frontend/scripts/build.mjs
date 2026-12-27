import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..", "..");
const entryPoint = path.join(rootDir, "frontend", "src", "index.ts");
const outDir = path.join(rootDir, "frontend", "dist");
const outFile = path.join(outDir, "semaver-inject.js");

mkdirSync(outDir, { recursive: true });

await esbuild.build({
  entryPoints: [entryPoint],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["es2022"],
  outfile: outFile,
  minify: false,
  sourcemap: false,
  legalComments: "none",
});

console.log(`Built ${path.relative(rootDir, outFile)}`);
