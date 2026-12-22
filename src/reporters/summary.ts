import { plural } from "../core/text.js";
import type { Finding, Report } from "../core/types.js";

export function summaryLine({ summary, preset, packs }: Report): string {
  const counts = [plural(summary.errors, "error"), plural(summary.warnings, "warning")];
  if (summary.infos) counts.push(plural(summary.infos, "note"));
  const target = [`preset ${preset}`, ...(packs.length ? [`pack ${packs.join(", ")}`] : [])].join(", ");
  return `${counts.join(", ")} in ${plural(summary.files, "file")} (${target})`;
}

export function skippedLine({ skipped }: Report): string | undefined {
  if (!skipped.length) return undefined;
  const shown = skipped.slice(0, 5).join(", ");
  const rest = skipped.length > 5 ? ` and ${skipped.length - 5} more` : "";
  return `Not checked, no loader yet: ${shown}${rest}. Export as .glb to lint them.`;
}

export const NO_ASSETS = "No supported assets found (.glb, .gltf, .png, .jpg, .webp, .ktx2).";

export function groupByFile(findings: Finding[]): Map<string, Finding[]> {
  const groups = new Map<string, Finding[]>();
  for (const finding of findings) {
    const group = groups.get(finding.file);
    if (group) group.push(finding);
    else groups.set(finding.file, [finding]);
  }
  return groups;
}
