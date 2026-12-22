import { stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { z } from "zod";
import { lintPath, version, type LintOptions } from "../core/engine.js";
import { AssetlintUsageError, errorMessage } from "../core/errors.js";
import { appendEvents, eventsFor, type EventName } from "../core/events.js";
import type { Report } from "../core/types.js";
import { DEFAULT_PRESET, listPresets } from "../presets/index.js";

/**
 * A deliberately small MCP server: newline-delimited JSON-RPC 2.0 over stdio, tools only.
 * It sits next to an engine's own MCP server and never proxies, writes assets or opens a socket.
 */
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
/** Keeps a badly broken folder from flooding an agent's context. */
const MAX_FINDINGS = 100;

const lintArgs = {
  preset: z
    .enum(listPresets().map(({ name }) => name) as [string, ...string[]])
    .optional()
    .describe(`Target budget preset. Default: ${DEFAULT_PRESET}.`),
  packs: z.array(z.enum(["unity", "unreal"])).optional().describe("Engine rule packs to add to the universal rules."),
  strict: z.boolean().optional().describe("Treat warnings as blocking."),
};
const fileArgs = z.strictObject({ path: z.string().min(1).describe("Path to a .glb, .gltf, .png, .jpg, .webp or .ktx2 file."), ...lintArgs });
const dirArgs = z.strictObject({ path: z.string().min(1).describe("Directory to scan recursively."), ...lintArgs });
const noArgs = z.strictObject({});

const annotations = { readOnlyHint: true, openWorldHint: false };
const tools = [
  {
    name: "assetlint_check_file",
    description:
      "Check one game asset for broken geometry, scale, UVs, textures, materials, naming and engine compatibility. Returns findings with a fixHint for each. Run it before importing an asset into Unity, Unreal, Blender or a WebGL scene.",
    inputSchema: z.toJSONSchema(fileArgs),
    annotations,
  },
  {
    name: "assetlint_check_dir",
    description:
      "Check every supported asset under a directory, including the total size budget. Run it before a build. Returns at most 100 findings, errors first.",
    inputSchema: z.toJSONSchema(dirArgs),
    annotations,
  },
  {
    name: "assetlint_list_presets",
    description: "List the target presets and their triangle, texture, size, material and bone budgets.",
    inputSchema: z.toJSONSchema(noArgs),
    annotations,
  },
];

export interface McpServerOptions {
  input?: Readable;
  output?: Writable;
  /** Path of the NDJSON event log. Off when omitted. */
  eventLog?: string;
  provider?: string;
  /** Defaults to the name the MCP client reports about itself. */
  agent?: string;
}

interface RpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

class RpcError extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
  }
}

/** Serves until the input stream ends. */
export async function runMcpServer(options: McpServerOptions = {}): Promise<void> {
  const { input = process.stdin, output = process.stdout, eventLog, provider = "mcp" } = options;
  let agent = options.agent;
  const send = (message: object) => output.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

  async function check(event: EventName, path: string, wantDirectory: boolean, lint: LintOptions) {
    const isDirectory = (await stat(path).catch(() => undefined))?.isDirectory();
    if (isDirectory !== undefined && isDirectory !== wantDirectory) {
      throw new AssetlintUsageError(`${path} is a ${isDirectory ? "directory; use assetlint_check_dir" : "file; use assetlint_check_file"}.`);
    }
    const report = await lintPath(path, lint);
    if (eventLog) {
      await appendEvents(eventLog, eventsFor(report, { event, provider, agent })).catch((error) =>
        console.error(`assetlint could not write ${eventLog}: ${errorMessage(error)}`),
      );
    }
    return summarize(report);
  }

  async function callTool(name: unknown, args: unknown): Promise<object> {
    switch (name) {
      case "assetlint_check_file": {
        const { path, ...lint } = parseArgs(fileArgs, args);
        return check("mcp.check_file", path, false, lint);
      }
      case "assetlint_check_dir": {
        const { path, ...lint } = parseArgs(dirArgs, args);
        return check("mcp.check_dir", path, true, lint);
      }
      case "assetlint_list_presets":
        parseArgs(noArgs, args);
        return { presets: listPresets() };
      default:
        throw new RpcError(-32602, `Unknown tool: ${String(name)}`);
    }
  }

  async function handle({ method, params = {} }: RpcRequest): Promise<object> {
    switch (method) {
      case "initialize": {
        const client = params.clientInfo as { name?: unknown } | undefined;
        if (!agent && typeof client?.name === "string") agent = client.name;
        const requested = params.protocolVersion as string;
        return {
          protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: "assetlint", version },
          instructions: "Check assets before importing or building with them, apply each fixHint, then check again.",
        };
      }
      case "ping":
        return {};
      case "tools/list":
        return { tools };
      case "tools/call":
        try {
          const result = await callTool(params.name, params.arguments ?? {});
          return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
        } catch (error) {
          if (error instanceof RpcError) throw error;
          // Tool failures go back as results so the model can read them and correct itself.
          return { content: [{ type: "text", text: errorMessage(error) }], isError: true };
        }
      default:
        throw new RpcError(-32601, `Method not found: ${method}`);
    }
  }

  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    let request: RpcRequest;
    try {
      request = JSON.parse(line);
    } catch {
      send({ id: null, error: { code: -32700, message: "Parse error" } });
      continue;
    }
    if (request?.jsonrpc !== "2.0" || typeof request.method !== "string") {
      // Responses have no method; this server sends no requests, so anything else is malformed.
      send({ id: null, error: { code: -32600, message: "Invalid Request" } });
      continue;
    }
    if (request.id === undefined || request.id === null) continue; // notification
    try {
      send({ id: request.id, result: await handle(request) });
    } catch (error) {
      const code = error instanceof RpcError ? error.code : -32603;
      send({ id: request.id, error: { code, message: errorMessage(error) } });
    }
  }
}

function parseArgs<T>(schema: z.ZodType<T>, args: unknown): T {
  const result = schema.safeParse(args);
  if (!result.success) throw new AssetlintUsageError(`Invalid arguments:\n${z.prettifyError(result.error)}`);
  return result.data;
}

function summarize({ status, preset, packs, strict, summary, findings, skipped }: Report) {
  const rank = { error: 0, warn: 1, info: 2 };
  const ordered = [...findings].sort((a, b) => rank[a.severity] - rank[b.severity]);
  return {
    status,
    preset,
    packs,
    strict,
    summary,
    findings: ordered.slice(0, MAX_FINDINGS),
    omittedFindings: Math.max(0, ordered.length - MAX_FINDINGS),
    skipped: skipped.slice(0, MAX_FINDINGS),
  };
}
