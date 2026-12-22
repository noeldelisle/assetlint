import type { Report } from "../core/types.js";
import { groupByFile, NO_ASSETS, skippedLine, summaryLine } from "./summary.js";

/** Asset-controlled names must not break the table or inject markup into a PR comment. */
function escape(text: string): string {
  return text.replace(/[\\`*_[\]<>|~#@]/g, (char) => (char === "@" ? "@\u200b" : `\\${char}`));
}

export function formatMarkdown(report: Report): string {
  const lines = [`## assetlint: ${report.status.toUpperCase()}`, "", escape(summaryLine(report)), ""];
  for (const [file, findings] of groupByFile(report.findings)) {
    lines.push(`### ${file === "." ? "Whole folder" : escape(file)}`, "");
    lines.push("| Severity | Rule | Actual | Expected | Fix |", "| --- | --- | --- | --- | --- |");
    for (const { severity, ruleId, actual, expected, fixHint } of findings) {
      lines.push(`| ${severity} | ${ruleId} | ${escape(actual)} | ${escape(expected)} | ${escape(fixHint)} |`);
    }
    lines.push("");
  }
  const skipped = skippedLine(report);
  if (skipped) lines.push(escape(skipped), "");
  if (!report.summary.files) lines.push(NO_ASSETS, "");
  return lines.join("\n").trimEnd();
}
