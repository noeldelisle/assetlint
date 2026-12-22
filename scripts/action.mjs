/**
 * Entry point of action.yml. Uses the SDK rather than the CLI so that several paths, a log format and
 * a SARIF file come out of one lint run. Inputs arrive as environment variables, never as shell text.
 */
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { exitCodeFor, formatReport, lintPath } from "../dist/index.js";

const input = (name) => (process.env[`ASSETLINT_${name}`] ?? "").trim();
const list = (value, separator) => value.split(separator).map((item) => item.trim()).filter(Boolean);

function setOutput(name, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

/** Rewrites a report's paths from lint-root-relative to workspace-relative. */
async function fromWorkspace(target, report) {
  const root = resolve((await stat(target)).isDirectory() ? target : dirname(target));
  const prefix = relative(process.cwd(), root).split(sep).join("/");
  const rebase = (file) => (file === "." ? prefix || "." : prefix ? `${prefix}/${file}` : file);
  const rebaseAll = (items) => items.map((item) => ({ ...item, file: rebase(item.file) }));
  return { ...report, assets: rebaseAll(report.assets), findings: rebaseAll(report.findings), skipped: report.skipped.map(rebase) };
}

function merge(reports) {
  const summary = { files: 0, errors: 0, warnings: 0, infos: 0, skipped: 0 };
  for (const report of reports) for (const key of Object.keys(summary)) summary[key] += report.summary[key];
  return {
    ...reports[0],
    status: summary.errors ? "fail" : summary.warnings ? "warn" : "pass",
    summary,
    assets: reports.flatMap(({ assets }) => assets),
    findings: reports.flatMap(({ findings }) => findings),
    skipped: reports.flatMap(({ skipped }) => skipped),
  };
}

try {
  const options = {
    ...(input("PRESET") && { preset: input("PRESET") }),
    packs: list(input("PACK"), /[\s,]+/),
    strict: input("STRICT") === "true",
  };
  const targets = list(input("PATH"), "\n");
  if (!targets.length) throw new Error('the "path" input is empty');

  const reports = [];
  for (const target of targets) reports.push(await fromWorkspace(target, await lintPath(target, options)));
  const report = merge(reports);

  // Asset names are untrusted: keep one that looks like "::command::" from being run by the runner.
  const token = randomUUID();
  console.log(`::stop-commands::${token}\n${formatReport(report, input("FORMAT") || "terminal")}\n::${token}::`);

  const sarifFile = input("SARIF_FILE") || (input("UPLOAD_SARIF") === "true" ? "assetlint.sarif" : "");
  if (sarifFile) {
    mkdirSync(dirname(resolve(sarifFile)), { recursive: true });
    writeFileSync(sarifFile, `${formatReport(report, "sarif")}\n`);
    setOutput("sarif-file", sarifFile);
  }
  setOutput("files", report.summary.files);
  setOutput("errors", report.summary.errors);
  setOutput("warnings", report.summary.warnings);
  process.exitCode = exitCodeFor(report);
} catch (error) {
  console.error(`assetlint: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 3;
}
setOutput("exit-code", process.exitCode);
