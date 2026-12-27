import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { box, type ModelBuilder, png } from "../scripts/fixtures.js";
import { lintPath, type LintOptions } from "../src/core/engine.js";
import { codes, lint, lintModel, of } from "./helpers.js";

const nanite: LintOptions = { preset: "unreal-nanite", packs: ["unreal"] };
const mobile: LintOptions = { preset: "unreal-mobile", packs: ["unreal"] };

it("packs are opt-in", async () => {
  const report = await lintModel((b) => void b.node("SM_Thing", b.mesh("SM_Thing", b.primitive(box(), b.material("")))), {
    preset: "unreal-nanite",
  });
  expect(codes(report)).toEqual([]);
});

describe("UE001 Nanite materials", () => {
  const withAlpha = (mode: "OPAQUE" | "MASK" | "BLEND", options: LintOptions) =>
    lintModel((b) => void b.node("SM_Thing", b.mesh("SM_Thing", b.primitive(box(), b.material("M_A", (m) => m.setAlphaMode(mode))))), options);

  it("rejects BLEND, accepts MASK and OPAQUE and only applies to Nanite presets", async () => {
    expect(of(await withAlpha("BLEND", nanite), "UE001")[0]).toMatchObject({ severity: "error" });
    expect(of(await withAlpha("MASK", nanite), "UE001")).toEqual([]);
    expect(of(await withAlpha("OPAQUE", nanite), "UE001")).toEqual([]);
    expect(of(await withAlpha("BLEND", mobile), "UE001")).toEqual([]);
  });

  it("treats transmission as translucent", async () => {
    const { ModelBuilder } = await import("../scripts/fixtures.js");
    const b = new ModelBuilder();
    b.node("SM_Thing", b.mesh("SM_Thing", b.primitive(box(), b.material("M_Glass"))));
    const gltf = await b.gltf((json) => {
      json.extensionsUsed = ["KHR_materials_transmission"];
      json.materials[0].extensions = { KHR_materials_transmission: { transmissionFactor: 1 } };
    });
    expect(of(await lint("SM_Thing.gltf", gltf, nanite), "UE001")).toHaveLength(1);
  });
});

describe("UE002 material slots", () => {
  const withMaterials = (...names: (string | null)[]) =>
    lintModel(
      (b) => void b.node("SM_Thing", b.mesh("SM_Thing", ...names.map((n) => b.primitive(box(), n === null ? null : b.material(n))))),
      nanite,
    );

  it.each([
    [["M_A", "M_A"], "duplicate material name", "error"],
    [["M_A", ""], "unnamed", "error"],
    [["M_A", null], "no material assigned", "error"],
    [["Material.001"], "auto-generated", "warn"],
  ] as const)("%j -> %s", async (names, text, severity) => {
    const [finding] = of(await withMaterials(...names), "UE002");
    expect(finding!.actual).toContain(text);
    expect(finding!.severity).toBe(severity);
  });

  it("accepts unique, descriptive names", async () => {
    expect(of(await withMaterials("M_Wood", "MI_Iron"), "UE002")).toEqual([]);
  });
});

describe("UE003 collision", () => {
  const withHull = (hull: string, material = false) =>
    lintModel((b: ModelBuilder) => {
      const m = b.material("M_A");
      b.node("SM_Rock_02", b.mesh("SM_Rock_02", b.primitive(box(), m)));
      b.node(hull, b.mesh(hull, b.primitive(box(), material ? m : null)));
    }, nanite);

  it.each(["UCX_SM_Rock_02", "UCX_SM_Rock_02_01", "UBX_SM_Rock_02_1", "USP_SM_Rock_02", "UCP_SM_Rock_02_00"])("accepts %s", async (name) => {
    const report = await withHull(name);
    expect(of(report, "UE003")).toEqual([]);
    expect(of(report, "UE002")).toEqual([]);
  });

  it.each([
    ["UCX_SM_Tree_01", "matches no render mesh"],
    ["UCX_SM_Rock_02.001", "matches no render mesh"],
    ["ucx_SM_Rock_02", "malformed"],
    ["UBX-SM_Rock_02", "malformed"],
    ["USPSM_Rock_02", "malformed"],
  ])("rejects %s", async (name, text) => {
    const [finding] = of(await withHull(name), "UE003");
    expect(finding).toMatchObject({ severity: "error" });
    expect(finding!.actual).toContain(text);
  });

  it("does not mistake ordinary names for collision", async () => {
    expect(of(await withHull("USPistol", true), "UE003")).toEqual([]);
  });

  it("warns about render materials on hulls", async () => {
    expect(of(await withHull("UCX_SM_Rock_02", true), "UE003")).toMatchObject([{ severity: "warn" }]);
  });
});

describe("UE004 naming", () => {
  it.each(["T_Rock_D.png", "T_Rock_N.png", "T_Rock_ORM.png"])("accepts %s", async (name) => {
    expect(of(await lint(name, png(4, 4), nanite), "UE004")).toEqual([]);
  });

  it.each([
    ["rock_albedo.png", "T_rock_D"],
    ["rock_normal_gl.png", "T_rock_N"],
    ["T_Rock.png", "T_Rock_D"],
  ])("suggests a name for %s", async (name, suggestion) => {
    expect(of(await lint(name, png(4, 4), nanite), "UE004")[0]!.fixHint).toContain(`"${suggestion}"`);
  });

  it("expects SM_ for static meshes, SK_ for skinned ones and M_ for materials", async () => {
    const model = (b: ModelBuilder) => void b.node("Rock", b.mesh("Rock", b.primitive(box(), b.material("Stone"))));
    const hints = of(await lintModel(model, nanite, "Rock.glb"), "UE004").map((f) => f.fixHint);
    expect(hints).toEqual(['Rename to "SM_Rock".', 'Rename to "M_Stone".']);
    const skinned = await lintModel((b) => void b.skinnedBox("Hero", b.material("M_Skin")), nanite, "SM_Hero.glb");
    expect(of(skinned, "UE004")[0]!.fixHint).toContain("SK_Hero");
  });
});

describe("UE005 normal maps", () => {
  it.each(["rock_nor_gl.png", "Rock_NormalGL.png", "T_Rock_Normal_OpenGL.png"])("warns on %s", async (name) => {
    expect(of(await lint(name, png(4, 4), nanite), "UE005")).toMatchObject([{ severity: "warn" }]);
  });

  it.each(["T_Rock_N.png", "rock_nor_dx.png", "opengl_logo.png"])("is silent on %s", async (name) => {
    expect(of(await lint(name, png(4, 4), nanite), "UE005")).toEqual([]);
  });

  const withNormalMap = (name: string) =>
    lintModel((b) => {
      const material = b.material("M_A", (m) => m.setNormalTexture(b.texture(name, png(4, 4))));
      b.node("SM_Thing", b.mesh("SM_Thing", b.primitive(box(), material)));
    }, nanite);

  it("only notes a valid glTF normal map, without failing the asset", async () => {
    const report = await withNormalMap("T_Rock_N");
    expect(of(report, "UE005")).toMatchObject([{ severity: "info" }]);
    expect(report.status).toBe("pass");
  });

  it("warns when a glTF embeds a DirectX map", async () => {
    expect(of(await withNormalMap("rock_normal_dx"), "UE005")).toMatchObject([{ severity: "warn" }]);
  });
});

describe("UE006 lightmap UVs", () => {
  const withUvs = (uvs: 1 | 2, options: LintOptions) =>
    lintModel((b) => void b.node("SM_Thing", b.mesh("SM_Thing", b.primitive(box(), b.material("M_A"), { uvs }))), options);

  it("applies to non-Nanite static meshes", async () => {
    expect(of(await withUvs(1, mobile), "UE006")).toHaveLength(1);
    expect(of(await withUvs(2, mobile), "UE006")).toEqual([]);
    expect(of(await withUvs(1, nanite), "UE006")).toEqual([]);
  });

  it("skips skinned meshes", async () => {
    expect(of(await lintModel((b) => void b.skinnedBox("SK_A", b.material("M_A")), mobile, "SK_A.glb"), "UE006")).toEqual([]);
  });
});

const unity: LintOptions = { preset: "unity-pc", packs: ["unity"] };

describe("UN001 transforms", () => {
  const placed = (transform: Parameters<ModelBuilder["node"]>[2], size = 1) =>
    lintModel((b) => void b.node("Crate", b.mesh("Crate", b.primitive(box([size, size, size]), b.material("M_A"))), transform), unity);

  it("recognises a Z-up leftover", async () => {
    const [finding] = of(await placed({ r: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2] }), "UN001");
    expect(finding!.actual).toContain("Z-up");
    expect(finding!.fixHint).toContain("+Y Up");
  });

  it("flags unit mismatches and offset roots, and accepts identity", async () => {
    expect(of(await placed({}, 150), "UN001")[0]).toMatchObject({ severity: "error" });
    expect(of(await placed({ t: [0.3, 0, 0] }), "UN001")).toMatchObject([{ severity: "warn" }]);
    expect(of(await placed({}), "UN001")).toEqual([]);
  });
});

describe("UN001 and AL002 agree on the fix", () => {
  it("both reset the node scale of Barrel.glb and never apply or rescale it", async () => {
    const barrel = fileURLToPath(new URL("../examples/broken-game/props/Barrel.glb", import.meta.url));
    const report = await lintPath(barrel, { preset: "unity-mobile", packs: ["unity"] });
    const al002 = of(report, "AL002");
    const un001 = of(report, "UN001");
    expect(al002.map(({ severity }) => severity)).toEqual(["error", "error"]);
    expect(un001.map(({ severity }) => severity)).toEqual(["error", "warn"]);
    expect(un001[0]!.fixHint).toBe(al002[0]!.fixHint);
    for (const { fixHint } of [...al002, ...un001]) {
      expect(fixHint).toMatch(/reset (it|the scale|the node scale) to 1, 1, 1/i);
      expect(fixHint).toMatch(/instead of applying it|do not apply it/i);
      // Any of these on top of the reset would shrink the barrel to 0.9 cm.
      expect(fixHint).not.toMatch(/scale (the mesh )?by|Scale Factor|apply all transforms/i);
    }
  });

  it("both rescale when the mesh itself has the wrong units", async () => {
    const report = await lintModel((b) => void b.node("Crate", b.mesh("Crate", b.primitive(box([150, 150, 150]), b.material("M_A")))), unity);
    expect(of(report, "AL002")[0]!.fixHint).toContain("scale the mesh by 0.01");
    expect(of(report, "UN001")[0]!.fixHint).toContain("scale by 0.01");
  });

  it("neither asks for a reset that would leave the size wrong", async () => {
    // Both render at 90 m, and still would with every node scale reset to 1.
    const cancelled = await lintModel((b) => {
      const child = b.node("Crate", b.mesh("Crate", b.primitive(box([90, 90, 90]), b.material("M_A"))), { s: [100, 100, 100] });
      b.node("Root", undefined, { s: [0.01, 0.01, 0.01] }).addChild(child);
    }, unity);
    const sibling = await lintModel((b) => {
      b.node("Crate", b.mesh("Crate", b.primitive(box([90, 90, 90]), b.material("M_A"))));
      b.node("Handle", b.mesh("Handle", b.primitive(box([0.009, 0.009, 0.009]), b.material("M_B"))), { s: [100, 100, 100] });
    }, unity);
    for (const report of [cancelled, sibling]) {
      const findings = [...of(report, "AL002"), ...of(report, "UN001")];
      expect(findings).toHaveLength(4);
      for (const { fixHint } of findings) expect(fixHint).not.toMatch(/reset/i);
      expect(of(report, "AL002")[0]!.fixHint).toContain("scale the mesh by 0.01");
      expect(of(report, "UN001")[0]!.fixHint).toContain("scale by 0.01");
    }
  });

  it("both reset a scale on a rotated parent, and quote the size that results", async () => {
    const report = await lintModel((b) => {
      const child = b.node("Crate", b.mesh("Crate", b.primitive(box([0.6, 0.9, 0.6]), b.material("M_A"))), { t: [0.3, 0, 0] });
      b.node("Root", undefined, { s: [100, 100, 100], r: [0, 0, Math.SQRT1_2, Math.SQRT1_2] }).addChild(child);
    }, unity);
    expect(of(report, "AL002")[0]!.fixHint).toContain("reset it to 1, 1, 1 instead of applying it, which brings the longest side to about 0.9 m");
    expect(of(report, "UN001")[0]!.fixHint).toBe(of(report, "AL002")[0]!.fixHint);
  });

  it("both apply the scale when the final size is right", async () => {
    const report = await lintModel(
      (b) => void b.node("Crate", b.mesh("Crate", b.primitive(box([165, 165, 165]), b.material("M_A"))), { s: [0.01, 0.01, 0.01] }),
      unity,
    );
    expect(of(report, "AL002")).toMatchObject([{ severity: "warn", fixHint: expect.stringContaining("Bake scale") }]);
    expect(of(report, "UN001")).toMatchObject([{ severity: "warn", fixHint: expect.stringMatching(/^Apply all transforms/) }]);
  });
});

describe("UN002 WebGL bundle", () => {
  it("flags uncompressible textures for webgl only", async () => {
    expect(of(await lint("T_A_D.png", png(302, 200), { preset: "webgl", packs: ["unity"] }), "UN002")).toMatchObject([{ severity: "warn" }]);
    expect(of(await lint("T_A_D.png", png(300, 200), { preset: "webgl", packs: ["unity"] }), "UN002")).toEqual([]);
    expect(of(await lint("T_A_D.png", png(302, 200), unity), "UN002")).toEqual([]);
  });

  it("is stricter than the webgl preset about size", async () => {
    // Trailing bytes keep the PNG valid while pushing it past 2 MB, under the preset's 5 MB.
    const heavy = new Uint8Array(3 * 1024 ** 2);
    heavy.set(png(64, 64));
    const report = await lint("T_A_D.png", heavy, { preset: "webgl", packs: ["unity"] });
    expect(of(report, "UN002")).toMatchObject([{ severity: "error" }]);
    expect(of(report, "AL007")).toEqual([]);
  });
});

describe("UN003 prefab hygiene", () => {
  const parts = (...names: string[]) =>
    lintModel((b) => {
      const material = b.material("M_A");
      for (const name of names) b.node(name, b.mesh(name, b.primitive(box(), material)));
    }, unity);

  it("flags unmerged AI exports but accepts named parts", async () => {
    expect(of(await parts("mesh_0", "mesh_1"), "UN003")).toHaveLength(2);
    expect(of(await parts("Door", "Frame", "Handle"), "UN003")).toEqual([]);
    expect(of(await parts(...Array.from({ length: 9 }, (_, i) => `Plank${i}`)), "UN003")).toHaveLength(1);
  });
});
