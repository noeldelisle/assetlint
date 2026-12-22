import pc from "picocolors";
import type { Report, Severity } from "../core/types.js";
import { groupByFile, NO_ASSETS, skippedLine, summaryLine } from "./summary.js";

export function formatTerminal(report: Report, options: { color?: boolean } = {}): string {
  const c = options.color === undefined ? pc : pc.createColors(options.color);
  const badge: Record<Severity, string> = {
    error: c.red("error"),
    warn: c.yellow("warn "),
    info: c.blue("note "),
  };
  const lines: string[] = [];
  for (const [file, findings] of groupByFile(report.findings)) {
    lines.push(c.bold(file === "." ? "(whole folder)" : file));
    for (const finding of findings) {
      lines.push(`  ${badge[finding.severity]}  ${c.bold(finding.ruleId)}`);
      lines.push(`         actual    ${finding.actual}`);
      lines.push(`         expected  ${finding.expected}`);
      lines.push(`         ${c.cyan("fix")}       ${finding.fixHint}`);
    }
    lines.push("");
  }
  const skipped = skippedLine(report);
  if (skipped) lines.push(c.yellow(skipped));
  if (!report.summary.files) lines.push(c.yellow(NO_ASSETS));
  const verdict = { pass: c.green("PASS"), warn: c.yellow("WARN"), fail: c.red("FAIL") }[report.status];
  lines.push(`${c.bold(verdict)}  ${summaryLine(report)}`);
  return lines.join("\n");
}
