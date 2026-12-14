// Bundles the action into one self-contained dist/index.js and refuses to ship anything unexpected.
import { build } from "esbuild";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pkg = path.dirname(fileURLToPath(import.meta.url));
// `node build.mjs [outDir]`: the freshness test builds elsewhere so it never overwrites the committed bundle.
const outDir = path.resolve(process.argv[2] ?? path.join(pkg, "dist"));
const outfile = path.join(outDir, "index.js");

rmSync(outfile, { force: true });

const { metafile } = await build({
  absWorkingDir: pkg,
  entryPoints: ["src/index.ts"],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  // Unminified on purpose: the committed bundle stays reviewable.
  minify: false,
  sourcemap: false,
  legalComments: "none",
  logLevel: "info",
  metafile: true,
});

function fail(reason) {
  rmSync(outfile, { force: true });
  throw new Error(reason);
}

// No engine / layout sources and no third-party packages: only this package's src/.
const foreign = Object.keys(metafile.inputs).filter((f) => !f.startsWith("src/"));
if (foreign.length) fail(`Bundle pulls in files outside src/:\n  ${foreign.join("\n  ")}`);

const bundle = readFileSync(outfile, "utf8");
const FORBIDDEN = [
  ["e-mail address", /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/],
  ["API or access token", /(?:amk_live_|sk_live_|sk-ant-|ghp_|ghs_|github_pat_|AKIA)[A-Za-z0-9_-]{8,}/],
  ["JWT", /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}/],
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["local home path", /\/(?:Users|home)\/[A-Za-z0-9._-]+\//],
];
for (const [label, pattern] of FORBIDDEN) {
  const hit = pattern.exec(bundle);
  if (hit) fail(`Bundle contains a possible ${label} at offset ${hit.index}`);
}
