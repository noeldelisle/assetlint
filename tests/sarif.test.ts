import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Ajv } from "ajv";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";
import { version } from "../src/core/engine.js";
import type { Report } from "../src/core/types.js";
import { formatReport, lintPath, type Rule } from "../src/index.js";
import { formatSarif } from "../src/reporters/sarif.js";
import { brokenGame, cleanCrate, png } from "../scripts/fixtures.js";
import { lint, tempDir } from "./helpers.js";

// The OASIS schema is draft-04, which Ajv 8 dropped. Without its id and $schema it reads the same as draft-07.
const { id: _id, $schema: _schema, ...schema } = JSON.parse(
  readFileSync(new URL("./schemas/sarif-schema-2.1.0.json", import.meta.url), "utf8"),
);
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats.default(ajv);
const validate = ajv.compile(schema);

/** Formats, checks against the official schema and returns the only run. */
function sarif(report: Report, root?: string) {
  const log = JSON.parse(formatReport(report, "sarif", { root }));
  expect(validate(log), JSON.stringify(validate.errors, null, 2)).toBe(true);
  expect(log.runs).toHaveLength(1);
  return log.runs[0];
}

const uris = (run: any): string[] => run.results.map((r: any) => r.locations[0].physicalLocation.artifactLocation.uri);

describe("sarif reporter", () => {
  it("rejects a malformed log, so the schema check means something", () => {
    expect(validate({ version: "2.1.0", runs: [{ results: [] }] })).toBe(false);
  });

  it("describes the tool and every active rule", async () => {
    const universal = sarif(await lint("SM_Crate.glb", await cleanCrate()));
    expect(universal.results).toEqual([]);
    expect(universal.tool.driver).toMatchObject({ name: "assetlint", version });
    const ids = (run: any) => run.tool.driver.rules.map((rule: any) => rule.id.slice(0, 5));
    expect(ids(universal)).toContain("AL000");
    expect(ids(universal)).toContain("AL010");
    expect(ids(universal)).not.toContain("UE001");
    expect(ids(sarif(await lint("SM_Crate.glb", await cleanCrate(), { packs: ["unreal"] })))).toContain("UE001");
    for (const rule of universal.tool.driver.rules) {
      expect(rule.shortDescription.text).not.toBe("");
      expect(["error", "warning", "note"]).toContain(rule.defaultConfiguration.level);
    }
  });

  it("maps findings to results", async () => {
    const files = await Promise.all(Object.entries(brokenGame).map(async ([name, make]) => [name, await make()] as const));
    const report = await lintPath(await tempDir(Object.fromEntries(files)));
    const run = sarif(report);
    expect(run.results).toHaveLength(report.findings.length);
    run.results.forEach((result: any, i: number) => {
      const finding = report.findings[i]!;
      expect(result.ruleId).toBe(finding.ruleId);
      expect(run.tool.driver.rules[result.ruleIndex].id).toBe(finding.ruleId);
      expect(result.level).toBe({ error: "error", warn: "warning", info: "note" }[finding.severity]);
      expect(result.message.text).toContain(finding.actual);
      expect(result.message.text).toContain(finding.fixHint);
      expect(result.locations[0].physicalLocation).not.toHaveProperty("region");
    });
    expect(uris(run)).toContain("props/tripo_output%20(1).glb");
    // Several findings of one rule on one file must stay separate alerts.
    const prints = run.results.map((result: any) => result.partialFingerprints.primaryLocationLineHash);
    expect(new Set(prints).size).toBe(prints.length);
  });

  it("maps info to note", async () => {
    const report = await lint("T_A_D.png", png(300, 256), { rules: { AL006: "info" } });
    expect(sarif(report).results[0].level).toBe("note");
  });

  it("reports paths from the working directory, or from the lint root when that is elsewhere", async () => {
    const report = await lint("T_A_D.png", png(300, 256));
    expect(uris(sarif(report, join(process.cwd(), "game assets/ui")))).toEqual(["game%20assets/ui/T_A_D.png"]);
    expect(uris(sarif(report, process.cwd()))).toEqual(["T_A_D.png"]);
    expect(uris(sarif(report, join(process.cwd(), "..", "elsewhere")))).toEqual(["T_A_D.png"]);
  });

  it("keeps fingerprints when only measurements change", async () => {
    const print = async (size: number) =>
      sarif(await lint("T_A_D.png", png(size, 256))).results[0].partialFingerprints.primaryLocationLineHash;
    expect(await print(300)).toBe(await print(301));
  });

  it("points whole-folder findings at the folder", async () => {
    const dir = await tempDir({ "T_A_D.png": png(64, 64) });
    const report = await lintPath(dir, { budgets: { maxFolderBytes: 1 } });
    expect(uris(sarif(report))).toEqual(["."]);
    expect(uris(sarif(report, join(process.cwd(), "assets")))).toEqual(["assets"]);
  });

  it("notes assets that were not checked, and describes custom rules", async () => {
    const rule: Rule = { id: "XX001-no", severity: "warn", description: "", check: () => [{ actual: "a", expected: "b", fixHint: "c" }] };
    const dir = await tempDir({ "T_A_D.png": png(64, 64), "a.fbx": "x" });
    const run = sarif(await lintPath(dir, { extraRules: [rule] }));
    expect(run.invocations[0].toolExecutionNotifications[0].message.text).toContain("a.fbx");
    expect(run.tool.driver.rules[run.results[0].ruleIndex].id).toBe("XX001-no");
  });

  it("does not let an asset name become a link", async () => {
    const report = await lint("T_A_D.png", png(300, 256));
    report.findings[0]!.actual = "[click](https://example.invalid)";
    expect(JSON.parse(formatSarif(report)).runs[0].results[0].message.text).not.toContain("](");
  });
});

it("formatReport rejects an unknown format", async () => {
  const report = await lint("T_A_D.png", png(64, 64));
  expect(() => formatReport(report, "xml" as never)).toThrow(/Unknown format "xml"/);
});
