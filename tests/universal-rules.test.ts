import { describe, expect, it } from "vitest";
import { box, cleanCrate, flipWinding, grid, png } from "../scripts/fixtures.js";
import { listPresets } from "../src/presets/index.js";
import { codes, lint, lintModel, of, tempDir } from "./helpers.js";
import { lintPath } from "../src/core/engine.js";

describe("clean asset", () => {
  it.each(listPresets().map(({ name }) => name))("passes %s with every pack", async (preset) => {
    const report = await lint("SM_Crate.glb", await cleanCrate(), { preset, packs: ["unity", "unreal"], strict: true });
    expect(report.findings).toEqual([]);
    expect(report.status).toBe("pass");
  });
});

describe("AL001 triangle budget", () => {
  const dense = (n: number) => (b: Parameters<Parameters<typeof lintModel>[0]>[0]) =>
    void b.node("SM_Thing", b.mesh("SM_Thing", b.primitive(grid(n), b.material("M_A"))));

  it("compares against the preset and accepts the exact limit", async () => {
    expect(of(await lintModel(dense(10), { budgets: { maxTriangles: 200 } }), "AL001")).toEqual([]);
    const [finding] = of(await lintModel(dense(10), { budgets: { maxTriangles: 199 } }), "AL001");
    expect(finding).toMatchObject({ severity: "error", actual: "200 triangles" });
    expect(finding!.fixHint).toContain("SM_Thing");
  });

  it("counts instances and ignores collision hulls", async () => {
    const report = await lintModel((b) => {
      const material = b.material("M_A");
      const mesh = b.mesh("SM_Thing", b.primitive(box(), material));
      b.node("SM_Thing", mesh);
      b.node("SM_Thing_Copy", mesh);
      b.node("UCX_SM_Thing", b.mesh("UCX_SM_Thing", b.primitive(box())));
    });
    expect(report.assets[0]!.stats).toMatchObject({ triangles: 24, drawCalls: 2 });
  });

  it("is relaxed for Nanite", () => {
    const budget = Object.fromEntries(listPresets().map((p) => [p.name, p.budgets.maxTriangles]));
    for (const name of ["webgl", "unity-mobile", "unity-pc", "unreal-mobile"]) {
      expect(budget["unreal-nanite"]).toBeGreaterThan(budget[name]! * 10);
    }
  });
});

describe("AL002 scale", () => {
  const sized = (size: number, s = 1) =>
    lintModel((b) => void b.node("SM_Thing", b.mesh("SM_Thing", b.primitive(box([size, size, size]), b.material("M_A"))), { s: [s, s, s] }));

  it("explains a cm/m mix-up in either direction", async () => {
    expect(of(await sized(120), "AL002")[0]!.fixHint).toContain("scale the mesh by 0.01");
    expect(of(await sized(0.012), "AL002")[0]!.fixHint).toContain("scale the mesh by 100");
  });

  it("asks to reset, not apply, a node scale that is itself the mistake", async () => {
    const findings = of(await sized(1, 100), "AL002");
    expect(findings).toHaveLength(2);
    for (const { fixHint, severity } of findings) {
      expect(fixHint).toMatch(/reset/i);
      expect(severity).toBe("error");
    }
  });

  it("only warns, and asks to apply the node scale, when the final size is right", async () => {
    // Like the Khronos Duck.glb: a 165-unit mesh under a 0.01 node scale renders at 1.65 m.
    const report = await sized(165, 0.01);
    expect(report.assets[0]!.stats!.size![0]).toBeCloseTo(1.65);
    const findings = of(report, "AL002");
    expect(findings).toMatchObject([{ severity: "warn", expected: "node scale 1, 1, 1" }]);
    expect(findings[0]!.fixHint).toContain("Bake scale");
    expect(report.status).toBe("warn");
  });

  it("keeps the node scale an error when the final size is out of bounds for another reason", async () => {
    // 1200 m: a scale of 2 does not explain it, so the scale is not the culprit but the asset is still broken.
    const findings = of(await sized(600, 2), "AL002");
    expect(findings.map(({ severity }) => severity)).toEqual(["error", "error"]);
    expect(findings[1]!.actual).toContain("unapplied scale 2, 2, 2");
    expect(findings[1]!.fixHint).toContain("Bake scale");
  });

  it("judges the final size by the active budgets", async () => {
    const scaled = (maxSizeMeters: number) =>
      lintModel((b) => void b.node("SM_Thing", b.mesh("SM_Thing", b.primitive(box(), b.material("M_A"))), { s: [3, 3, 3] }), { budgets: { maxSizeMeters } });
    expect(of(await scaled(3), "AL002").map(({ severity }) => severity)).toEqual(["warn"]);
    expect(of(await scaled(2), "AL002").map(({ severity }) => severity)).toEqual(["error", "error"]);
  });

  it("finds scale on a parent node", async () => {
    const report = await lintModel((b) => {
      const child = b.node("SM_Thing", b.mesh("SM_Thing", b.primitive(box(), b.material("M_A"))));
      b.node("Pivot", undefined, { s: [2, 2, 2] }).addChild(child);
    });
    expect(of(report, "AL002")[0]!.actual).toContain("Pivot");
    expect(report.assets[0]!.stats!.size).toEqual([2, 2, 2]);
  });

  it("reports NaN positions", async () => {
    const report = await lintModel((b) => {
      const geometry = box();
      geometry.positions[0] = NaN;
      b.node("SM_Thing", b.mesh("SM_Thing", b.primitive(geometry, b.material("M_A"))));
    });
    expect(of(report, "AL002")[0]!.actual).toContain("NaN");
  });
});

describe("AL003 pivot", () => {
  const at = (offset: [number, number, number], t: [number, number, number] = [0, 0, 0]) =>
    lintModel((b) => void b.node("SM_Thing", b.mesh("SM_Thing", b.primitive(box([1, 1, 1], offset), b.material("M_A"))), { t }));

  it("accepts base, center and corner pivots", async () => {
    for (const offset of [[0, 0, 0], [0, -0.5, 0], [0.5, 0, 0.5]] as const) {
      expect(of(await at([...offset]), "AL003")).toEqual([]);
    }
  });

  it("flags a far pivot, also when a node transform hides it", async () => {
    const [finding] = of(await at([12, 0, 0]), "AL003");
    expect(finding).toMatchObject({ severity: "warn" });
    expect(finding!.fixHint).toContain("(-12, 0, 0)");
    expect(of(await at([12, 0, 0], [-12, 0, 0]), "AL003")).toHaveLength(1);
  });
});

describe("AL004 normals and winding", () => {
  const model = (geometry: ReturnType<typeof box>, normals = true) =>
    lintModel((b) => void b.node("SM_Thing", b.mesh("SM_Thing", b.primitive(geometry, b.material("M_A"), { normals }))));

  it("flags missing normals", async () => {
    expect(of(await model(box(), false), "AL004")[0]!.actual).toContain("no NORMAL");
  });

  it("flags NaN and zero-length normals and counts them", async () => {
    const geometry = box();
    geometry.normals.splice(0, 6, 0, 0, 0, NaN, 0, 1);
    expect(of(await model(geometry), "AL004")[0]!.actual).toContain("2 NaN or zero-length normals");
  });

  it("only notes zero-length normals that belong to zero-area faces", async () => {
    // Two extra vertices that form a collapsed triangle with an existing corner, as decimation leaves behind.
    const geometry = box();
    const first = geometry.positions.length / 3;
    geometry.positions.push(...geometry.positions.slice(0, 3), ...geometry.positions.slice(0, 3));
    geometry.normals.push(0, 0, 0, 0, 0, 0);
    geometry.uvs.push(0, 0, 0, 0);
    geometry.indices.push(0, first, first + 1);
    const report = await model(geometry);
    expect(of(report, "AL004")).toMatchObject([{ severity: "info", actual: expect.stringContaining("2 zero-length normals") }]);
    expect(report.status).toBe("pass");

    // NaN is corrupt data even there, and the same zero normals on a visible face are still an error.
    geometry.normals.splice(first * 3, 1, NaN);
    expect(of(await model(geometry), "AL004").map((f) => f.severity)).toEqual(["error", "info"]);
    geometry.positions.splice(first * 3, 6, 1, 0, 0, 0, 1, 0);
    geometry.normals.splice(first * 3, 1, 0);
    expect(of(await model(geometry), "AL004")[0]).toMatchObject({ severity: "error" });
  });

  it("flags faces wound against their normals", async () => {
    expect(of(await model(flipWinding(box())), "AL004")[0]!.actual).toContain("inside-out");
  });

  it("flags a consistently inverted closed mesh, where normals and winding agree", async () => {
    const geometry = flipWinding(box());
    geometry.normals = geometry.normals.map((v) => -v);
    expect(of(await model(geometry), "AL004")[0]!.actual).toContain("100%");
  });

  it("does not guess about open surfaces", async () => {
    const geometry = flipWinding(grid(2));
    geometry.normals = geometry.normals.map((v) => -v);
    expect(of(await model(geometry), "AL004")).toEqual([]);
  });

  it("flags a partly flipped mesh", async () => {
    const geometry = box();
    geometry.indices = [...flipWinding(box()).indices.slice(0, 6), ...geometry.indices.slice(6)];
    expect(of(await model(geometry), "AL004")[0]!.actual).toContain("17%");
  });
});

describe("AL005 UVs", () => {
  it("requires UVs only for textured materials", async () => {
    const build = (textured: boolean) =>
      lintModel((b) => {
        const material = b.material("M_A", (m) => textured && m.setBaseColorTexture(b.texture("T_A_D", png(4, 4))));
        b.node("SM_Thing", b.mesh("SM_Thing", b.primitive(box(), material, { uvs: 0 })));
      });
    expect(of(await build(true), "AL005")).toHaveLength(1);
    expect(of(await build(false), "AL005")).toEqual([]);
  });

  it("checks the UV set the texture actually samples", async () => {
    const report = await lintModel((b) => {
      const material = b.material("M_A", (m) => {
        m.setBaseColorTexture(b.texture("T_A_D", png(4, 4)));
        m.getBaseColorTextureInfo()!.setTexCoord(1);
      });
      b.node("SM_Thing", b.mesh("SM_Thing", b.primitive(box(), material)));
    });
    expect(of(report, "AL005")[0]!.expected).toContain("TEXCOORD_1");
  });
});

describe("AL006 textures", () => {
  it("separates oversized (error) from non-power-of-two (warn)", async () => {
    expect(of(await lint("T_A_D.png", png(4096, 4096)), "AL006").map((f) => f.severity)).toEqual(["error"]);
    expect(of(await lint("T_A_D.png", png(300, 256)), "AL006").map((f) => f.severity)).toEqual(["warn"]);
    expect(of(await lint("T_A_D.png", png(2048, 1024)), "AL006")).toEqual([]);
  });

  it.each([
    [3000, 2000, 2048],
    [2100, 900, 2048],
    [1500, 1500, 1500],
    [1400, 700, 1500],
  ])("gives one resize target that fixes everything: %i x %i, budget %i", async (width, height, maxTextureSize) => {
    const options = { budgets: { maxTextureSize } };
    const hints = of(await lint("T_A_D.png", png(width, height), options), "AL006").map((f) => /(\d+) x (\d+) px/.exec(f.fixHint)!);
    expect(new Set(hints.map(([size]) => size)).size).toBe(1);
    expect(of(await lint("T_A_D.png", png(Number(hints[0]![1]), Number(hints[0]![2])), options), "AL006")).toEqual([]);
  });

  it("warns about 4K textures on small props only", async () => {
    const prop = (size: number) =>
      lintModel(
        (b) => {
          const material = b.material("M_A", (m) => m.setBaseColorTexture(b.texture("T_A_D", png(4096, 4096))));
          b.node("SM_Thing", b.mesh("SM_Thing", b.primitive(box([size, size, size]), material)));
        },
        { preset: "unity-pc" },
      );
    expect(of(await prop(0.3), "AL006")[0]!.actual).toContain("0.3 m prop");
    expect(of(await prop(3), "AL006")).toEqual([]);
  });

  it("adds up VRAM across textures", async () => {
    const report = await lintModel(
      (b) => {
        const material = b.material("M_A", (m) =>
          m.setBaseColorTexture(b.texture("T_A_D", png(1024, 1024))).setNormalTexture(b.texture("T_A_N", png(1024, 1024))),
        );
        b.node("SM_Thing", b.mesh("SM_Thing", b.primitive(box(), material)));
      },
      { budgets: { maxTextureVramBytes: 8 * 1024 ** 2 } },
    );
    expect(of(report, "AL006")[0]!.actual).toBe("~10.67 MB of texture VRAM");
  });
});

describe("AL007 size", () => {
  it("checks each file and the folder total", async () => {
    const dir = await tempDir({ "SM_A.glb": await cleanCrate(), "SM_B.glb": await cleanCrate() });
    expect(of(await lintPath(dir, { budgets: { maxFileBytes: 1000 } }), "AL007").map((f) => f.file)).toEqual(["SM_A.glb", "SM_B.glb"]);
    const folder = of(await lintPath(dir, { budgets: { maxFolderBytes: 3000 } }), "AL007");
    expect(folder).toHaveLength(1);
    expect(folder[0]).toMatchObject({ file: ".", severity: "error" });
  });
});

describe("AL008 naming", () => {
  it.each(["my crate.glb", "crate#1.glb", "tripo_output.glb", "mesh_0.glb", "Scene.glb", "Cube.001.glb"])("flags %s", async (name) => {
    expect(of(await lint(name, await cleanCrate()), "AL008")).toHaveLength(1);
  });

  it.each(["SM_Crate.glb", "scenery-rock.glb", "Meshwork_01.glb", "Cubicle.glb"])("accepts %s", async (name) => {
    expect(of(await lint(name, await cleanCrate()), "AL008")).toEqual([]);
  });
});

describe("AL009 materials", () => {
  it("counts used materials only", async () => {
    const build = (used: number) =>
      lintModel((b) => {
        const materials = Array.from({ length: 6 }, (_, i) => b.material(`M_${i}x`));
        b.node("SM_Thing", b.mesh("SM_Thing", ...materials.slice(0, used).map((m) => b.primitive(box(), m))));
      });
    expect(of(await build(5), "AL009")[0]!.actual).toBe("5 materials");
    expect(of(await build(4), "AL009")).toEqual([]);
  });
});

describe("AL010 rigs", () => {
  const rig = (weight: number, bones: number) =>
    lintModel((b) => void b.skinnedBox("SK_Hero", b.material("M_Skin"), weight, bones), {}, "SK_Hero.glb");

  it("accepts a sound rig", async () => {
    expect(codes(await rig(1, 64))).toEqual([]);
  });

  it("flags too many bones and unnormalized weights", async () => {
    expect(of(await rig(1, 65), "AL010")[0]!.actual).toBe("65 bones");
    expect(of(await rig(0.6, 2), "AL010")[0]!.actual).toContain("24 vertices");
  });
});
