import { createHash } from "node:crypto";
import { relative, sep } from "node:path";
import { LOAD_RULE_ID } from "../core/engine.js";
import type { Finding, Report, Severity } from "../core/types.js";
import { builtinRules } from "../rules/index.js";
import type { Rule } from "../rules/types.js";
import { skippedLine } from "./summary.js";

const PROJECT_URL = "https://github.com/noeldelisle/assetlint";
const SOURCE_ROOT = "%SRCROOT%";
const LEVELS: Record<Severity, "error" | "warning" | "note"> = { error: "error", warn: "warning", info: "note" };

const loadRule: Pick<Rule, "id" | "severity" | "description"> = {
  id: LOAD_RULE_ID,
  severity: "error",
  description: "The asset could not be read, or could only be checked in part.",
};

/** `root` as a `/`-separated prefix below the working directory; empty when it is outside. */
function prefixOf(root: string | undefined): string[] {
  const path = root === undefined ? "" : relative(process.cwd(), root);
  const segments = path.split(sep).filter(Boolean);
  return segments[0] === ".." || /^[a-z]:$/i.test(segments[0] ?? "") ? [] : segments;
}

function uriOf(file: string, prefix: string[]): string {
  const segments = [...prefix, ...(file === "." ? [] : file.split("/"))];
  return segments.map(encodeURIComponent).join("/") || ".";
}

function describeRules(report: Report) {
  const known = [loadRule, ...builtinRules.filter(({ pack }) => !pack || report.packs.includes(pack))];
  const ids = new Set(known.map(({ id }) => id));
  // Custom rules passed to the SDK: a report carries their ids but not their descriptions.
  const custom = new Map(
    report.findings
      .filter(({ ruleId }) => !ids.has(ruleId))
      .map(({ ruleId, severity }) => [ruleId, { id: ruleId, severity, description: ruleId }]),
  );
  return [...known, ...custom.values()].map(({ id, severity, description }) => ({
    id,
    shortDescription: { text: description },
    fullDescription: { text: description },
    help: { text: `${description} Each result says how to fix it.` },
    helpUri: `${PROJECT_URL}#rules`,
    defaultConfiguration: { level: LEVELS[severity] },
  }));
}

function messageOf({ actual, expected, fixHint }: Finding): string {
  // SARIF viewers turn "[text](target)" into a link, and asset names are untrusted.
  return `${actual}. Expected: ${expected}. Fix: ${fixHint}`.replaceAll("](", "] (");
}

/**
 * SARIF 2.1.0, as accepted by github/codeql-action/upload-sarif.
 *
 * GitHub resolves URIs against the repository root, so findings are reported relative to the working
 * directory; `root` is the directory that `Finding.file` is relative to. Assets have no line numbers,
 * so results carry no `region` and apply to the whole file.
 */
export function formatSarif(report: Report, { root }: { root?: string } = {}): string {
  const prefix = prefixOf(root);
  const rules = describeRules(report);
  const ruleIndex = new Map(rules.map(({ id }, index) => [id, index]));
  const occurrences = new Map<string, number>();

  const results = report.findings.map((finding) => {
    const uri = uriOf(finding.file, prefix);
    const key = `${finding.ruleId}|${uri}`;
    const occurrence = occurrences.get(key) ?? 0;
    occurrences.set(key, occurrence + 1);
    return {
      ruleId: finding.ruleId,
      ruleIndex: ruleIndex.get(finding.ruleId)!,
      level: LEVELS[finding.severity],
      message: { text: messageOf(finding) },
      locations: [{ physicalLocation: { artifactLocation: { uri, uriBaseId: SOURCE_ROOT } } }],
      // The key GitHub tracks alerts by. Measured values are left out, so a re-export keeps its alert.
      partialFingerprints: {
        primaryLocationLineHash: createHash("sha256").update(`${key}|${occurrence}`).digest("hex").slice(0, 32),
      },
    };
  });

  const skipped = skippedLine(report);
  const log = {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: report.tool,
            version: report.version,
            semanticVersion: report.version,
            informationUri: PROJECT_URL,
            rules,
          },
        },
        originalUriBaseIds: { [SOURCE_ROOT]: { description: { text: "The directory assetlint was run from." } } },
        invocations: [
          {
            executionSuccessful: true,
            ...(skipped && { toolExecutionNotifications: [{ level: "note", message: { text: skipped } }] }),
          },
        ],
        results,
      },
    ],
  };
  return JSON.stringify(log, null, 2);
}
