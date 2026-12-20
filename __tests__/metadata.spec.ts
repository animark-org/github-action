// action.yml is the public interface: it must declare exactly what the sources read and write.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file: string): string => readFileSync(path.join(root, file), "utf8");
const action = read("action.yml");

const declared = (section: string): string[] => {
  const block = action.split(new RegExp(`^${section}:\\n`, "m"))[1]?.split(/^\S/m)[0] ?? "";
  return [...block.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1] ?? "").sort();
};
const used = (file: string, call: RegExp): string[] => [...new Set([...read(file).matchAll(call)].map((m) => m[1] ?? ""))].sort();

describe("action.yml", () => {
  it("declares the inputs the sources read", () => {
    expect(declared("inputs")).toEqual(used("src/inputs.ts", /getInput\(io, "(\w+)"\)/g));
  });

  it("declares the outputs the sources set", () => {
    expect(declared("outputs")).toEqual(used("src/main.ts", /setOutput\(io, "(\w+)"/g));
  });

  it("has Marketplace metadata and runs the committed bundle", () => {
    for (const line of [/^name: /m, /^description: /m, /^author: 'Animark Ops'$/m, /^branding:$/m, /using: 'node24'/, /main: 'dist\/index\.js'/]) {
      expect(action).toMatch(line);
    }
  });
});

describe("README", () => {
  const readme = read("README.md");
  const table = (heading: string): string[][] => {
    const block = readme.split(new RegExp(`^## ${heading}\\n`, "m"))[1]?.split(/^## /m)[0] ?? "";
    return block
      .split("\n")
      .filter((l) => l.startsWith("| `"))
      .map((l) => l.split("|").slice(1, -1).map((c) => c.trim()));
  };
  const name = (cell: string | undefined): string => (cell ?? "").replace(/`/g, "");

  it("lists exactly the inputs of action.yml, with the same defaults", () => {
    const rows = table("Inputs");
    expect(rows.map((r) => name(r[0])).sort()).toEqual(declared("inputs"));
    for (const row of rows) {
      const block = action.split(new RegExp(`^ {2}${name(row[0])}:\\n`, "m"))[1]?.split(/^ {2}\w+:/m)[0] ?? "";
      const def = /default: '?(.*?)'?$/m.exec(block)?.[1];
      expect(name(row[1]), `default of ${name(row[0])}`).toBe(def ?? "(none)");
    }
  });

  it("lists exactly the outputs of action.yml", () => {
    expect(table("Outputs").map((r) => name(r[0])).sort()).toEqual(declared("outputs"));
  });

  it("no longer promises a higher quota for api_key", () => {
    for (const text of [readme, action]) expect(text).not.toMatch(/higher[- ]quota/i);
    expect(action).toMatch(/Token for a private animark-runner/);
  });
});
