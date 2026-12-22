import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AssetGuardError, createAssetGuard, type GuardMode } from "../src/index.js";
import { eventSchema } from "../src/core/events.js";
import { box, cleanCrate, ModelBuilder, png } from "../scripts/fixtures.js";
import { tempDir } from "./helpers.js";

async function setup(mode: GuardMode, extra = {}) {
  const dir = await tempDir({
    "SM_Good.glb": await cleanCrate(),
    "T_Huge_D.png": png(4096, 4096),
    "T_Odd_D.png": png(300, 256),
  });
  const logger = { warn: vi.fn() };
  return { dir, logger, guard: createAssetGuard({ mode, logger, ...extra }) };
}

describe("modes", () => {
  it("observe: reports, never logs or blocks", async () => {
    const { dir, guard, logger } = await setup("observe");
    const result = await guard.registerAsset(join(dir, "T_Huge_D.png"));
    expect(result).toMatchObject({ ok: false, allowed: true, status: "fail", verified: "file" });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("warn: logs but allows", async () => {
    const { dir, guard, logger } = await setup("warn");
    expect((await guard.registerAsset(join(dir, "T_Huge_D.png"))).allowed).toBe(true);
    expect(logger.warn).toHaveBeenCalledOnce();
    await guard.registerAsset(join(dir, "SM_Good.glb"));
    expect(logger.warn).toHaveBeenCalledOnce();
  });

  it("enforce: registration throws with the full result attached", async () => {
    const { dir, guard } = await setup("enforce");
    const error = await guard.registerAsset(join(dir, "T_Huge_D.png")).catch((e) => e);
    expect(error).toBeInstanceOf(AssetGuardError);
    expect(error.result).toMatchObject({ allowed: false });
    expect(error.result.fixHints[0]).toContain("Resize to 2048 x 2048");
    await expect(guard.registerAsset(join(dir, "SM_Good.glb"))).resolves.toMatchObject({ ok: true, allowed: true, fixHints: [] });
  });

  it("enforce: warnings block only under strict", async () => {
    const lax = await setup("enforce");
    expect((await lax.guard.beforeImport({ file: join(lax.dir, "T_Odd_D.png") })).allowed).toBe(true);
    const strict = await setup("enforce", { strict: true });
    expect((await strict.guard.beforeImport({ file: join(strict.dir, "T_Odd_D.png") })).allowed).toBe(false);
  });
});

describe("runtime hooks", () => {
  it("return structured failures instead of throwing", async () => {
    const { dir, guard } = await setup("enforce");
    expect(await guard.beforeBuild({ dir, preset: "webgl" })).toMatchObject({ allowed: false, report: { summary: { files: 3 } } });
    const missing = await guard.beforeImport({ file: join(dir, "gone.glb"), targetEngine: "unity" });
    expect(missing).toMatchObject({ allowed: false, report: { findings: [{ ruleId: "AL000-asset-load" }] } });
  });

  it("targetEngine adds the pack and a matching preset", async () => {
    const { dir, guard } = await setup("observe");
    const file = join(dir, "SM_Good.glb");
    expect((await guard.beforeImport({ file, targetEngine: "unreal" })).report).toMatchObject({ preset: "unreal-nanite", packs: ["unreal"] });
    expect((await guard.beforeImport({ file, targetEngine: "unity" })).report).toMatchObject({ preset: "unity-pc", packs: ["unity"] });
    expect((await guard.beforeImport({ file, targetEngine: "blender" })).report).toMatchObject({ preset: "webgl", packs: [] });
    const mobile = createAssetGuard({ mode: "observe", preset: "unreal-mobile" });
    expect((await mobile.beforeImport({ file, targetEngine: "unreal" })).report.preset).toBe("unreal-mobile");
    expect((await mobile.beforeImport({ file, targetEngine: "unity" })).report.preset).toBe("unity-pc");
  });

  it("a Nanite-only problem depends on the target", async () => {
    const b = new ModelBuilder();
    b.node("SM_Lamp", b.mesh("SM_Lamp", b.primitive(box(), b.material("M_Glass", (m) => m.setAlphaMode("BLEND")))));
    const file = join(await tempDir({ "SM_Lamp.glb": await b.glb() }), "SM_Lamp.glb");
    const guard = createAssetGuard({ mode: "enforce" });
    expect((await guard.beforeImport({ file, targetEngine: "unity" })).allowed).toBe(true);
    expect((await guard.beforeImport({ file, targetEngine: "unreal" })).allowed).toBe(false);
  });
});

describe("metadata registration", () => {
  it("checks declared numbers and says it saw nothing else", async () => {
    const guard = createAssetGuard({ mode: "observe", preset: "unity-mobile" });
    const result = await guard.registerAsset({
      name: "props/tripo_output.glb",
      triangles: 180_000,
      bones: 200,
      materials: 5,
      sizeMeters: [180, 180, 60],
      textures: [{ name: "T_A", width: 4096, height: 4096 }],
    });
    expect(result.verified).toBe("metadata");
    const rules = new Set(result.report.findings.filter((f) => f.severity !== "info").map((f) => f.ruleId.slice(0, 5)));
    expect(rules).toEqual(new Set(["AL001", "AL002", "AL006", "AL008", "AL009", "AL010"]));
    expect((await guard.registerAsset({ name: "SM_Crate.glb", triangles: 100 })).ok).toBe(true);
  });

  it("needs a name or a path", async () => {
    await expect(createAssetGuard().registerAsset({ triangles: 1 })).rejects.toThrow(/name/);
  });
});

it("rejects bad options at construction", () => {
  expect(() => createAssetGuard({ preset: "nope" })).toThrow(/Unknown preset/);
  expect(() => createAssetGuard({ mode: "loud" as GuardMode })).toThrow(/Unknown guard mode/);
});

describe("event log", () => {
  it("appends exactly the documented fields, one line per asset", async () => {
    const { dir } = await setup("observe");
    const eventLog = join(dir, "logs", "assetlint-events.jsonl");
    const guard = createAssetGuard({ mode: "observe", eventLog, provider: "anthropic", agent: "claude-code" });
    await guard.beforeBuild({ dir, preset: "webgl" });
    await guard.registerAsset(join(dir, "SM_Good.glb"));
    const text = await readFile(eventLog, "utf8");
    const events = text.trimEnd().split("\n").map((line) => JSON.parse(line));
    expect(events).toHaveLength(4);
    for (const event of events) {
      expect(Object.keys(event)).toEqual(["ts", "provider", "agent", "engine", "event", "file", "preset", "status", "failedRules", "fileBytes"]);
    }
    expect(events[1]).toMatchObject({
      provider: "anthropic", agent: "claude-code", engine: "webgl", event: "guard.before_build",
      file: "T_Huge_D.png", status: "fail", failedRules: ["AL006-texture-budget"],
    });
    // Relative paths only: absolute ones leak user and project names.
    expect(text).not.toContain(dir);
  });

  it("refuses extra fields", () => {
    const event = { ts: new Date().toISOString(), provider: "a", agent: "b", engine: "webgl", event: "cli.check", file: "a.glb", preset: "webgl", status: "pass", failedRules: [], fileBytes: 1 };
    expect(eventSchema.safeParse(event).success).toBe(true);
    expect(eventSchema.safeParse({ ...event, prompt: "secret" }).success).toBe(false);
  });

  it("an unwritable log does not break the host", async () => {
    const { dir, logger } = await setup("observe");
    const guard = createAssetGuard({ mode: "observe", logger, eventLog: dir });
    await expect(guard.registerAsset(join(dir, "SM_Good.glb"))).resolves.toMatchObject({ ok: true });
    expect(logger.warn.mock.calls[0]![0]).toContain("could not write");
  });
});
