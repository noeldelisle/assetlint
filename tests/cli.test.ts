import { spawnSync } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { lintPath } from "../src/core/engine.js";
import { brokenAssets, cleanCrate, png, writeAssets } from "../scripts/fixtures.js";
import { tempDir } from "./helpers.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const examples = fileURLToPath(new URL("../examples/broken-assets", import.meta.url));
const run = (...args: string[]) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  return { status, stdout, stderr };
};

/** What each committed fixture exists to demonstrate. */
const intent: Record<string, string[]> = {
  "SM_DenseTiles.glb": ["AL001", "AL009", "UN003"],
  "SM_GiantBarrel.glb": ["AL002", "UN001"],
  "SM_FloatingPivot.glb": ["AL003"],
  "SM_InsideOut.glb": ["AL004"],
  "SM_NoUVs.glb": ["AL005"],
  "SM_MissingTexture.gltf": ["AL006"],
  "T_Oversized_D.png": ["AL006"],
  "rock_normal_gl.png": ["AL006", "UE004", "UE005", "UN002"],
  "tripo_output (1).glb": ["AL008", "UE002", "UN003"],
  "SM_ManyMaterials.glb": ["AL009", "UE002"],
  "SK_BadRig.glb": ["AL010"],
  "SM_BadCollision.glb": ["UE003"],
};

describe("examples/broken-assets", () => {
  it("stays under 50 KB and matches the generator", async () => {
    const files = await readdir(examples);
    expect(files.sort()).toEqual(Object.keys(brokenAssets).sort());
    const sizes = await Promise.all(files.map(async (file) => (await stat(join(examples, file))).size));
    expect(sizes.reduce((a, b) => a + b, 0)).toBeLessThan(50_000);

    const fresh = await tempDir();
    await writeAssets(fresh, brokenAssets);
    const options = { packs: ["unity", "unreal"] as ("unity" | "unreal")[] };
    expect((await lintPath(examples, options)).findings).toEqual((await lintPath(fresh, options)).findings);
  });

  it("trips the rules each fixture was made for", async () => {
    const { findings } = await lintPath(examples, { preset: "webgl", packs: ["unity", "unreal"] });
    for (const [file, rules] of Object.entries(intent)) {
      const hit = findings.filter((f) => f.file === file).map((f) => f.ruleId.slice(0, 5));
      expect(hit, file).toEqual(expect.arrayContaining(rules));
    }
    const nanite = await lintPath(examples, { preset: "unreal-nanite", packs: ["unreal"] });
    expect(nanite.findings.filter((f) => f.file === "SM_GlassLamp.glb").map((f) => f.ruleId)).toEqual(["UE001-nanite-material-compat"]);
  });
});

describe("cli", () => {
  it.each([["--preset", "webgl"], ["--preset", "unreal-nanite", "--pack", "unreal"]])("reports the examples in every format: %s %s", (...flags) => {
    const terminal = run(examples, ...flags);
    expect(terminal.status).toBe(1);
    expect(terminal.stdout).toContain("FAIL");
    const json = run(examples, ...flags, "--format", "json");
    expect(json.status).toBe(1);
    for (const finding of JSON.parse(json.stdout).findings) {
      expect(Object.keys(finding).sort()).toEqual(["actual", "expected", "file", "fixHint", "ruleId", "severity"]);
      expect(finding.fixHint).not.toBe("");
    }
    expect(run(examples, ...flags, "--format", "md").stdout).toContain("| Severity | Rule |");
  });

  it("uses the documented exit codes", async () => {
    const dir = await tempDir({ "T_Odd_D.png": png(300, 256), "SM_Crate.glb": await cleanCrate() });
    expect(run(join(dir, "SM_Crate.glb"), "--strict").status).toBe(0);
    expect(run(dir).status).toBe(0);
    expect(run(dir, "--strict").status).toBe(2);
    for (const args of [[], [join(dir, "gone")], [dir, "--preset", "ps1"], [dir, "--pack", "godot"], [dir, "--config", "gone.json"]]) {
      const result = run(...args);
      expect(result.status, args.join(" ")).toBe(3);
      expect(result.stderr).not.toBe("");
    }
  });

  it("accepts --pack before the path, repeatedly, and lets flags override the config", async () => {
    const dir = await tempDir({ "SM_Crate.glb": await cleanCrate(), "c.json": '{"preset":"unity-pc","rules":{"AL007":"off"}}' });
    const { stdout } = run("--pack", "unity", "--pack", "unreal", "--config", join(dir, "c.json"), "--preset", "webgl", "--format", "json", dir);
    expect(JSON.parse(stdout)).toMatchObject({ preset: "webgl", packs: ["unity", "unreal"], status: "pass" });
  });

  it("writes an event log", async () => {
    const dir = await tempDir({ "SM_Crate.glb": await cleanCrate() });
    run(dir, "--event-log", join(dir, "events.jsonl"));
    expect(JSON.parse(await readFile(join(dir, "events.jsonl"), "utf8"))).toMatchObject({ event: "cli.check", file: "SM_Crate.glb", status: "pass" });
  });
});
