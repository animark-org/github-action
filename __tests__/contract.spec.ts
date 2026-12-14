// The client against a real AniMark MCP endpoint: catches drift in the tool contract.
// Opt in with ANIMARK_CONTRACT_URL (and ANIMARK_CONTRACT_KEY for a protected runner); skipped otherwise.
import { describe, expect, it } from "vitest";
import { McpClient } from "../src/mcp-client";

const apiUrl = process.env.ANIMARK_CONTRACT_URL;
const apiKey = process.env.ANIMARK_CONTRACT_KEY;
const DSL = "flowchart\nnode a : Start\nnode b : End\na -> b";

describe.skipIf(!apiUrl)("live MCP contract", () => {
  it("validate, lint and render", { timeout: 60_000 }, async () => {
    const client = new McpClient({
      apiUrl: apiUrl ?? "",
      ...(apiKey ? { apiKey } : {}),
      fetch: globalThis.fetch,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
    await expect(client.validate(DSL)).resolves.toMatchObject({ valid: true, diagramType: "flowchart" });
    expect((await client.validate("nonsense")).errors.length).toBeGreaterThan(0);
    expect(Array.isArray((await client.lint(DSL)).diagnostics)).toBe(true);
    const render = await client.render(DSL, "dark");
    expect(render.svg?.startsWith("<svg")).toBe(true);
  });
});
