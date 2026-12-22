import { AssetlintUsageError } from "../core/errors.js";
import type { Report } from "../core/types.js";
import { formatJson } from "./json.js";
import { formatMarkdown } from "./markdown.js";
import { formatSarif } from "./sarif.js";
import { formatTerminal } from "./terminal.js";

export type ReportFormat = "terminal" | "json" | "md" | "sarif";
export const reportFormats: ReportFormat[] = ["terminal", "json", "md", "sarif"];

export interface FormatOptions {
  /** Directory the report's paths are relative to. Only `sarif` uses it, to emit repository paths. */
  root?: string;
}

const reporters: Record<ReportFormat, (report: Report, options: FormatOptions) => string> = {
  terminal: (report) => formatTerminal(report),
  json: formatJson,
  md: formatMarkdown,
  sarif: formatSarif,
};

export function formatReport(report: Report, format: ReportFormat = "terminal", options: FormatOptions = {}): string {
  if (!reportFormats.includes(format)) {
    throw new AssetlintUsageError(`Unknown format "${format}". Use ${reportFormats.join(", ")}.`);
  }
  return reporters[format](report, options);
}

export { formatJson, formatMarkdown, formatSarif, formatTerminal };
