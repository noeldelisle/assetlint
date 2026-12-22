import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { lintPath, type LintOptions } from "../src/core/engine.js";
import type { Finding, Report } from "../src/core/types.js";
import { ModelBuilder, writeAssets } from "../scripts/fixtures.js";

const created: string[] = [];
afterAll(async () => {
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

export async function tempDir(assets: Record<string, Uint8Array | string> = {}): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "assetlint-"));
  created.push(dir);
  await writeAssets(dir, Object.fromEntries(Object.entries(assets).map(([name, data]) => [name, () => data])));
  return dir;
}

/** Writes one asset and lints it. */
export async function lint(name: string, data: Uint8Array | string, options: LintOptions = {}): Promise<Report> {
  const dir = await tempDir();
  await writeFile(join(dir, name), data);
  return lintPath(join(dir, name), options);
}

export async function lintModel(build: (b: ModelBuilder) => void, options: LintOptions = {}, name = "SM_Thing.glb") {
  const b = new ModelBuilder();
  build(b);
  return lint(name, await b.glb(), options);
}

/** Findings of one rule, by its code. */
export function of(report: Report, code: string): Finding[] {
  return report.findings.filter(({ ruleId }) => ruleId.startsWith(`${code}-`));
}

/** Distinct rule codes in a report, errors and warnings only. */
export function codes(report: Report): string[] {
  return [...new Set(report.findings.filter((f) => f.severity !== "info").map((f) => f.ruleId.slice(0, 5)))].sort();
}
