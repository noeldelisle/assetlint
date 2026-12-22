import { appendFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { getPreset } from "../presets/index.js";
import { cleanText } from "./text.js";
import type { Report } from "./types.js";

export const DEFAULT_EVENT_LOG = "assetlint-events.jsonl";

/**
 * The complete event. Strict on purpose: anything not listed here (findings text, prompts,
 * absolute paths, binaries) is rejected rather than logged.
 */
export const eventSchema = z.strictObject({
  ts: z.iso.datetime(),
  provider: z.string(),
  agent: z.string(),
  engine: z.string(),
  event: z.enum(["cli.check", "guard.register", "guard.before_import", "guard.before_build", "mcp.check_file", "mcp.check_dir"]),
  /** Relative to the lint root. */
  file: z.string(),
  preset: z.string(),
  status: z.enum(["pass", "warn", "fail"]),
  failedRules: z.array(z.string()),
  fileBytes: z.number().nullable(),
});

export type AssetEvent = z.infer<typeof eventSchema>;
export type EventName = AssetEvent["event"];

export interface EventSource {
  event: EventName;
  /** Who runs the agent, e.g. `anthropic`. */
  provider?: string;
  /** Which agent or tool made the call, e.g. `claude-code`. */
  agent?: string;
}

/** One event per asset. `failedRules` lists rules that produced an error or warning. */
export function eventsFor(report: Report, source: EventSource, now = new Date()): AssetEvent[] {
  const rows = report.assets.map(({ file, status, fileBytes }) => ({ file, status, fileBytes: fileBytes ?? null }));
  const folder = report.findings.filter(({ file }) => file === ".");
  if (folder.length) {
    rows.push({ file: ".", status: folder.some(({ severity }) => severity === "error") ? "fail" : "warn", fileBytes: null });
  }
  return rows.map(({ file, status, fileBytes }) =>
    eventSchema.parse({
      ts: now.toISOString(),
      provider: cleanText(source.provider ?? "local", 64),
      agent: cleanText(source.agent ?? "assetlint", 64),
      engine: getPreset(report.preset).engine,
      event: source.event,
      file,
      preset: report.preset,
      status,
      failedRules: [
        ...new Set(
          report.findings.filter((f) => f.file === file && f.severity !== "info").map((f) => f.ruleId),
        ),
      ],
      fileBytes,
    }),
  );
}

export async function appendEvents(path: string, events: AssetEvent[]): Promise<void> {
  if (!events.length) return;
  const target = resolve(path);
  await mkdir(dirname(target), { recursive: true });
  await appendFile(target, events.map((event) => `${JSON.stringify(event)}\n`).join(""), "utf8");
}
