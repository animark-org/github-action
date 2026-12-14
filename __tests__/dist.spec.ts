// The runner executes the committed bundle, so it must match what the current sources build to.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const pkg = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("committed bundle", () => {
  it("is identical to a fresh build of src/", () => {
    const out = mkdtempSync(path.join(tmpdir(), "animark-dist-"));
    try {
      execFileSync(process.execPath, [path.join(pkg, "build.mjs"), out], { stdio: "pipe" });
      const fresh = readFileSync(path.join(out, "index.js"), "utf8");
      const committed = readFileSync(path.join(pkg, "dist/index.js"), "utf8");
      // A boolean keeps a failure readable instead of printing both bundles.
      expect(fresh === committed, "dist/index.js is stale: run `npm run build` and commit it").toBe(true);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
