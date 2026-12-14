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
