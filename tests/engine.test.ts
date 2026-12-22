import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { globToRegExp } from "../src/core/engine.js";
import { exitCodeFor, lintPath, loadConfigFile, type Rule } from "../src/index.js";
import { formatMarkdown } from "../src/reporters/markdown.js";
import { formatReport } from "../src/reporters/index.js";
import { formatTerminal } from "../src/reporters/terminal.js";
import { cleanCrate, png } from "../scripts/fixtures.js";
import { codes, lint, tempDir } from "./helpers.js";

describe("options", () => {
  it("rejects unknown presets, rules, budgets and paths", async () => {
    const dir = await tempDir();
    await expect(lintPath(dir, { preset: "ps1" })).rejects.toThrow(/Unknown preset "ps1"/);
    await expect(lintPath(dir, { rules: { AL999: "off" } })).rejects.toThrow(/Unknown rule "AL999"/);
    await expect(lintPath(dir, { budgets: { maxTris: 1 } as never })).rejects.toThrow(/maxTris/);
    await expect(lintPath(join(dir, "gone"))).rejects.toThrow(/Cannot read/);
  });

  it("overrides severity and disables rules, by code or full id", async () => {
    const npot = png(300, 256);
    expect((await lint("T_A_D.png", npot, { rules: { AL006: "error" } })).status).toBe("fail");
    expect((await lint("T_A_D.png", npot, { rules: { "AL006-texture-budget": "off" } })).findings).toEqual([]);
  });

  it("applies ignore globs", async () => {
    const dir = await tempDir({ "raw/bad.glb": "x", "SM_Crate.glb": await cleanCrate(), "deep/raw/bad.glb": "x" });
    expect((await lintPath(dir, { ignore: ["**/raw/**"] })).status).toBe("pass");
    expect((await lintPath(dir, { ignore: ["bad.glb"] })).status).toBe("pass");
    expect(globToRegExp("a/*.glb").test("a/b/c.glb")).toBe(false);
  });

  it("loads config files and explains bad ones", async () => {
    const dir = await tempDir({ "ok.json": '{"preset":"unity-pc"}', "bad.json": '{"preset":1}', "broken.json": "{" });
    await expect(loadConfigFile(join(dir, "ok.json"))).resolves.toEqual({ preset: "unity-pc" });
    await expect(loadConfigFile(join(dir, "bad.json"))).rejects.toThrow(/preset/);
    await expect(loadConfigFile(join(dir, "broken.json"))).rejects.toThrow(/Cannot read config/);
  });

  it("runs custom rules and loaders", async () => {
    const rule: Rule = {
      id: "XX001-no-crates",
      severity: "error",
      description: "",
      check: () => [{ actual: "a crate", expected: "no crates", fixHint: "Use a barrel." }],
    };
    const loader = {
      id: "obj",
      extensions: [".obj"],
      load: async (path: string, file: string) => ({ kind: "model" as const, path, file, dependencies: [], textures: [], notes: [] }),
    };
    expect(codes(await lint("Crate.obj", "", { extraRules: [rule], loaders: [loader] }))).toEqual(["XX001"]);
  });
});

it("exit codes: 0 pass, 1 errors, 2 strict warnings", async () => {
  const warn = png(300, 256);
  expect(exitCodeFor(await lint("T_A_D.png", png(64, 64), { strict: true }))).toBe(0);
  expect(exitCodeFor(await lint("T_A_D.png", png(4096, 4096), { strict: true }))).toBe(1);
  expect(exitCodeFor(await lint("T_A_D.png", warn, { strict: true }))).toBe(2);
  expect(exitCodeFor(await lint("T_A_D.png", warn))).toBe(0);
});

describe("reporters", () => {
  it("terminal shows actual, expected and fix", async () => {
    const text = formatTerminal(await lint("T_A_D.png", png(300, 256)), { color: false });
    expect(text).toMatch(/T_A_D\.png\n {2}warn {3}AL006-texture-budget\n {9}actual .+\n {9}expected .+\n {9}fix +Resize to 256 x 256/);
    expect(text).toContain("WARN  0 errors, 1 warning in 1 file (preset webgl)");
  });

  it("json round-trips the report", async () => {
    const report = await lint("T_A_D.png", png(300, 256));
    expect(JSON.parse(formatReport(report, "json"))).toEqual(report);
  });

  it("markdown escapes names that would break the table or ping people", async () => {
    const report = await lint("a.png", png(300, 256));
    report.findings[0]!.actual = "x | y <img> @team";
    const row = formatMarkdown(report).split("\n").find((line) => line.startsWith("| warn"))!;
    expect(row).toContain("x \\| y \\<img\\> @\u200bteam");
  });

  it("says so when nothing was checked", async () => {
    expect(formatTerminal(await lintPath(await tempDir()), { color: false })).toContain("No supported assets found");
  });
});
