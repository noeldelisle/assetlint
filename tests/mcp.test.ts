import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMcpServer } from "../src/mcp/server.js";
import { cleanCrate, png } from "../scripts/fixtures.js";
import { tempDir } from "./helpers.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

describe("with the official MCP client over stdio", () => {
  let dir: string;
  let client: Client;
  beforeAll(async () => {
    dir = await tempDir({ "SM_Crate.glb": await cleanCrate(), "T_Huge_D.png": png(4096, 4096) });
    client = new Client({ name: "test-agent", version: "1.0.0" });
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args: [cli, "mcp", "--event-log", join(dir, "events.jsonl")] }),
    );
  });
  afterAll(() => client.close());

  const call = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as any;

  it("lists the three tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(["assetlint_check_file", "assetlint_check_dir", "assetlint_list_presets"]);
    expect(tools[0]!.inputSchema).toMatchObject({ type: "object", required: ["path"] });
  });

  it("checks a file", async () => {
    const result = await call("assetlint_check_file", { path: join(dir, "T_Huge_D.png") });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ status: "fail", omittedFindings: 0 });
    expect(result.structuredContent.findings[0].fixHint).toContain("Resize");
    expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
  });

  it("checks a directory with preset and packs, and logs the client's name", async () => {
    const result = await call("assetlint_check_dir", { path: dir, preset: "unreal-nanite", packs: ["unreal"] });
    expect(result.structuredContent).toMatchObject({ status: "pass", preset: "unreal-nanite", summary: { files: 2 } });
    const events = (await readFile(join(dir, "events.jsonl"), "utf8")).trimEnd().split("\n").map((line) => JSON.parse(line));
    expect(events.at(-1)).toMatchObject({ agent: "test-agent", event: "mcp.check_dir", engine: "unreal" });
  });

  it("lists presets", async () => {
    expect((await call("assetlint_list_presets")).structuredContent.presets).toHaveLength(5);
  });

  it.each([
    ["assetlint_check_file", { path: "/no/such/file.glb" }, /Cannot read/],
    ["assetlint_check_file", {}, /path/],
    ["assetlint_check_file", { path: "x", preset: "ps1" }, /preset/],
    ["assetlint_check_file", { path: process.cwd() }, /use assetlint_check_dir/],
  ])("returns tool errors the model can read: %s %j", async (name, args, message) => {
    const result = await call(name, args);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(message);
  });
});

it("handles malformed input without dying", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const done = runMcpServer({ input, output });
  for (const line of [
    "not json",
    "[]",
    '{"jsonrpc":"2.0","method":"notifications/initialized"}',
    '{"jsonrpc":"2.0","id":1,"method":"nope"}',
    '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"nope"}}',
    '{"jsonrpc":"2.0","id":"a","method":"ping"}',
  ]) input.write(`${line}\n`);
  input.end();
  await done;
  const replies = output.read().toString().trimEnd().split("\n").map((line: string) => JSON.parse(line));
  expect(replies.map((r: any) => r.error?.code ?? r.result)).toEqual([-32700, -32600, -32601, -32602, {}]);
});
