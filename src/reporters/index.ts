import type { Report } from "../core/types.js";
import { formatJson } from "./json.js";
import { formatMarkdown } from "./markdown.js";
import { formatTerminal } from "./terminal.js";

export type ReportFormat = "terminal" | "json" | "md";
export const reportFormats: ReportFormat[] = ["terminal", "json", "md"];

const reporters: Record<ReportFormat, (report: Report) => string> = {
  terminal: formatTerminal,
  json: formatJson,
  md: formatMarkdown,
};

export function formatReport(report: Report, format: ReportFormat = "terminal"): string {
  return reporters[format](report);
}

export { formatJson, formatMarkdown, formatTerminal };
