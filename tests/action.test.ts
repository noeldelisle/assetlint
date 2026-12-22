import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cleanCrate, png } from "../scripts/fixtures.js";
import { tempDir } from "./helpers.js";

const script = fileURLToPath(new URL("../scripts/action.mjs", import.meta.url));

/** Runs the action's entry point the way action.yml does, with `cwd` as the workspace. */
async function runAction(cwd: string, inputs: Record<string, string>) {
  const outputFile = join(await tempDir({ out: "" }), "out");
  const env = {
    ...process.env,
    NO_COLOR: "1",
    GITHUB_OUTPUT: outputFile,
    ...Object.fromEntries(Object.entries(inputs).map(([name, value]) => [`ASSETLINT_${name}`, value])),
  };
  const { status, stdout, stderr } = spawnSync(process.execPath, [script], { cwd, env, encoding: "utf8" });
  const lines = (await readFile(outputFile, "utf8")).trim().split("\n");
  return { status, stdout, stderr, outputs: Object.fromEntries(lines.map((line) => line.split("="))) };
}

const workspace = async () =>
  tempDir({
    "a/T_Big_D.png": png(4096, 4096),
    "b/T_Odd_D.png": png(300, 256),
    "b/c/SM_Crate.glb": await cleanCrate(),
    "b/raw.fbx": "x",
  });

describe("GitHub Action entry point", () => {
  it("lints several paths, sets outputs and writes one SARIF run with workspace paths", async () => {
    const cwd = await workspace();
    const result = await runAction(cwd, { PATH: "a\n  b/ \n", SARIF_FILE: "reports/out.sarif" });
    expect(result.status, result.stderr).toBe(1);
    expect(result.outputs).toEqual({ "exit-code": "1", files: "3", errors: "1", warnings: "1", "sarif-file": "reports/out.sarif" });
    expect(result.stdout).toContain("FAIL  1 error, 1 warning in 3 files");
    expect(result.stdout).toContain("b/raw.fbx");
    const { runs } = JSON.parse(await readFile(join(cwd, "reports/out.sarif"), "utf8"));
    expect(runs).toHaveLength(1);
    expect(runs[0].results.map((r: any) => r.locations[0].physicalLocation.artifactLocation.uri)).toEqual(["a/T_Big_D.png", "b/T_Odd_D.png"]);
  });

  it("handles a single file, the workspace root, strict mode and packs", async () => {
    const cwd = await workspace();
    expect((await runAction(cwd, { PATH: "b/T_Odd_D.png" })).status).toBe(0);
    const strict = await runAction(cwd, { PATH: "b/T_Odd_D.png", STRICT: "true", PACK: "unity, unreal", FORMAT: "md" });
    expect(strict.outputs).toMatchObject({ "exit-code": "2", errors: "0" });
    expect(strict.stdout).toContain("### b/T\\_Odd\\_D.png");
    expect(strict.stdout).toContain("pack unity, unreal");
    expect((await runAction(cwd, { PATH: "." })).stdout).toContain("\na/T_Big_D.png\n");
  });

  it("writes SARIF by default only for an upload", async () => {
    const cwd = await workspace();
    expect((await runAction(cwd, { PATH: "b" })).outputs).not.toHaveProperty("sarif-file");
    expect((await runAction(cwd, { PATH: "b", UPLOAD_SARIF: "true" })).outputs["sarif-file"]).toBe("assetlint.sarif");
  });

  it.each<Record<string, string>>([{ PATH: "" }, { PATH: "gone" }, { PATH: "b", PRESET: "ps1" }, { PATH: "b", PACK: "godot" }, { PATH: "b", FORMAT: "xml" }])(
    "exits 3 on bad input: %o",
    async (inputs) => {
      const result = await runAction(await workspace(), inputs);
      expect(result.status).toBe(3);
      expect(result.stderr).toContain("assetlint: ");
      expect(result.outputs["exit-code"]).toBe("3");
    },
  );

  it("passes every input that action.yml declares", async () => {
    const yaml = await readFile(new URL("../action.yml", import.meta.url), "utf8");
    const source = await readFile(script, "utf8");
    const passed = [...yaml.matchAll(/ASSETLINT_(\w+): \$\{\{ inputs\.([\w-]+) \}\}/g)];
    const declared = [...yaml.split("\noutputs:")[0]!.matchAll(/^ {2}([\w-]+):$/gm)].map(([, name]) => name);
    expect(passed.map(([, , name]) => name)).toEqual(declared);
    for (const [, variable] of passed) expect(source).toContain(`input("${variable}")`);
  });
});
