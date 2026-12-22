#!/usr/bin/env node
import { stat } from "node:fs/promises";
import { dirname } from "node:path";
import { Command, InvalidArgumentError, Option } from "commander";
import { loadConfigFile } from "./core/config.js";
import { exitCodeFor, lintPath, version } from "./core/engine.js";
import { errorMessage } from "./core/errors.js";
import { appendEvents, DEFAULT_EVENT_LOG, eventsFor } from "./core/events.js";
import type { PackName } from "./core/types.js";
import { runMcpServer } from "./mcp/server.js";
import { DEFAULT_PRESET, listPresets } from "./presets/index.js";
import { formatReport, reportFormats, type ReportFormat } from "./reporters/index.js";

/** Bad usage or an internal failure, distinct from the 0/1/2 verdict on the assets. */
const EXIT_USAGE = 3;

interface CheckFlags {
  preset?: string;
  pack?: PackName[];
  format: ReportFormat;
  strict?: boolean;
  config?: string;
  eventLog?: string;
}

// Repeatable rather than variadic, so `--pack unreal ./assets` does not swallow the path.
function collectPack(value: string, previous: PackName[] = []): PackName[] {
  if (value !== "unity" && value !== "unreal") throw new InvalidArgumentError("Allowed choices are unity, unreal.");
  return [...previous, value];
}

const eventLogOption = () =>
  new Option("--event-log <path>", `append metadata-only NDJSON events, e.g. to ${DEFAULT_EVENT_LOG}`);
const source = { provider: process.env.ASSETLINT_PROVIDER, agent: process.env.ASSETLINT_AGENT };

const program = new Command()
  .name("assetlint")
  .description("Offline QA gate for game assets: Unity, Unreal Engine, Blender and glTF/WebGL.")
  .version(version)
  .enablePositionalOptions()
  .exitOverride((error) => process.exit(error.exitCode === 0 ? 0 : EXIT_USAGE))
  .argument("<dir-or-file>", "asset, or directory to scan recursively")
  .addOption(
    new Option("--preset <name>", `target budgets (default: ${DEFAULT_PRESET})`).choices(listPresets().map(({ name }) => name)),
  )
  .option("--pack <name>", "add an engine rule pack: unity or unreal (repeatable)", collectPack)
  .addOption(new Option("--format <format>", "report format").choices(reportFormats).default("terminal"))
  .option("--strict", "exit 2 when there are warnings")
  .option("--config <path>", "JSON config with budgets, rules and ignore globs")
  .addOption(eventLogOption())
  .addHelpText("after", "\nExit codes: 0 pass, 1 errors, 2 warnings with --strict, 3 usage error.")
  .action(async (target: string, flags: CheckFlags) => {
    const config = flags.config ? await loadConfigFile(flags.config) : {};
    const report = await lintPath(target, {
      ...config,
      ...(flags.preset && { preset: flags.preset }),
      ...(flags.pack && { packs: flags.pack }),
      ...(flags.strict && { strict: true }),
    });
    const root = (await stat(target)).isDirectory() ? target : dirname(target);
    process.stdout.write(`${formatReport(report, flags.format, { root })}\n`);
    // Not process.exit(): that can truncate a large report on a pipe.
    process.exitCode = exitCodeFor(report);
    if (flags.eventLog) {
      await appendEvents(flags.eventLog, eventsFor(report, { event: "cli.check", ...source })).catch((error) =>
        process.stderr.write(`assetlint: could not write event log: ${errorMessage(error)}\n`),
      );
    }
  });

program
  .command("mcp")
  .description("run the local MCP server on stdio")
  .addOption(eventLogOption())
  .action((flags: { eventLog?: string }) => runMcpServer({ ...source, ...flags }));

program.parseAsync().catch((error) => {
  process.stderr.write(`assetlint: ${errorMessage(error)}\n`);
  process.exitCode = EXIT_USAGE;
});
