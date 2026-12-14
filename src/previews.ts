// Writes rendered previews so a workflow can upload them as artifacts.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { RenderResult } from "./mcp-client";

/** Flat, collision free name: a path from the pull request never chooses where we write. */
export function previewBaseName(file: string): string {
  const slug = file.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "").slice(-80);
  return `${slug}-${createHash("sha256").update(file).digest("hex").slice(0, 8)}`;
}

export function writePreview(dir: string, file: string, side: "before" | "after", render: RenderResult): boolean {
  if (!render.svg) return false;
  mkdirSync(dir, { recursive: true });
  const base = path.join(dir, `${previewBaseName(file)}.${side}`);
  writeFileSync(`${base}.svg`, render.svg, "utf8");
  if (render.png) writeFileSync(`${base}.png`, Buffer.from(render.png, "base64"));
  return true;
}
