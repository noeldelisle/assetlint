import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { box, cleanCrate, grid, ModelBuilder, png } from "../scripts/fixtures.js";
import { lintPath } from "../src/core/engine.js";
import { codes, lint, of, tempDir } from "./helpers.js";

function crate(textured = false): ModelBuilder {
  const b = new ModelBuilder();
  const material = b.material("M_Crate", (m) => textured && m.setBaseColorTexture(b.texture("T_Crate_D", png(8, 8))));
  b.node("SM_Crate", b.mesh("SM_Crate", b.primitive(box(), material)));
  return b;
}

const externalTexture = (uri: string) => (json: any) => {
  json.images = [{ uri }];
  json.textures = [{ source: 0 }];
  json.materials[0].pbrMetallicRoughness = { baseColorTexture: { index: 0 } };
};

/** A KTX2 header is enough for dimension probing. */
function ktx2(width: number, height: number): Uint8Array {
  const bytes = Buffer.alloc(104);
  Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
  bytes.writeUInt32LE(width, 20);
  bytes.writeUInt32LE(height, 24);
  return new Uint8Array(bytes);
}

describe("broken files", () => {
  it.each([
    ["SM_A.glb", new Uint8Array()],
    ["SM_A.glb", new Uint8Array([1, 2, 3, 4])],
    ["SM_A.gltf", "{ not json"],
    ["SM_A.gltf", "{}"],
    ["T_A_D.png", new Uint8Array([1, 2, 3])],
  ])("reports %s as AL000 instead of throwing", async (name, data) => {
    const report = await lint(name, data);
    expect(report.status).toBe("fail");
    expect(of(report, "AL000")).toHaveLength(1);
  });

  it("reports a truncated GLB", async () => {
    expect(of(await lint("SM_A.glb", (await crate().glb()).slice(0, 700)), "AL000")).toHaveLength(1);
  });

  it("fails an unsupported file that was named explicitly", async () => {
    expect(of(await lint("SM_A.fbx", "x"), "AL000")[0]!.actual).toContain("unsupported");
  });

  it("reports a missing external buffer", async () => {
    const gltf = await crate().gltf((json) => (json.buffers[0].uri = "gone.bin"));
    expect(of(await lint("SM_A.gltf", gltf), "AL000")[0]!.actual).toContain("gone.bin");
  });

  it("survives a node cycle", async () => {
    const gltf = await crate().gltf((json) => (json.nodes[0].children = [0]));
    expect((await lint("SM_A.gltf", gltf)).status).toBe("fail");
  });
});

describe("external textures", () => {
  it("resolves percent-encoded and parent-relative URIs, and counts their bytes", async () => {
    const dir = await tempDir({
      "models/SM_Crate.gltf": await crate().gltf(externalTexture("../shared%20art/T_Crate_D.png")),
      "shared art/T_Crate_D.png": png(8, 8),
    });
    const report = await lintPath(join(dir, "models/SM_Crate.gltf"), { budgets: { maxFileBytes: 10 } });
    expect(of(report, "AL006")).toEqual([]);
    expect(of(report, "AL007")[0]!.actual).toContain("including 1 external file");
  });

  it("never fetches remote URIs", async () => {
    const report = await lint("SM_A.gltf", await crate().gltf(externalTexture("https://example.invalid/a.png")));
    expect(of(report, "AL006")[0]!.actual).toContain("not fetched");
  });

  it.skipIf(process.platform === "win32")("refuses devices, which would never finish reading", async () => {
    const report = await lint("SM_A.gltf", await crate().gltf(externalTexture("/dev/zero")));
    expect(of(report, "AL006")[0]!.actual).toContain("not a regular file");
  });

  it("reports a texture once when it is linted alongside its model", async () => {
    const dir = await tempDir({
      "SM_Crate.gltf": await crate().gltf(externalTexture("T_Crate_D.png")),
      "T_Crate_D.png": png(300, 256),
    });
    expect(of(await lintPath(dir), "AL006").map((f) => f.file)).toEqual(["T_Crate_D.png"]);
    expect(of(await lintPath(join(dir, "SM_Crate.gltf")), "AL006")).toHaveLength(1);
  });
});

describe("compressed and extended glTF", () => {
  it("still budgets Draco geometry, and says what it could not verify", async () => {
    const b = new ModelBuilder();
    b.node("SM_Tile", b.mesh("SM_Tile", b.primitive(grid(10), b.material("M_Tile"))));
    const gltf = await b.gltf((json) => {
      json.extensionsUsed = json.extensionsRequired = ["KHR_draco_mesh_compression"];
      json.accessors.forEach((accessor: any) => delete accessor.bufferView);
      const position = json.accessors[json.meshes[0].primitives[0].attributes.POSITION];
      position.min = [-0.5, 0, -0.5];
      position.max = [0.5, 0, 0.5];
    });
    const report = await lint("SM_Tile.gltf", gltf, { budgets: { maxTriangles: 100 } });
    expect(of(report, "AL001")[0]!.actual).toBe("200 triangles");
    expect(report.assets[0]!.stats!.size).toEqual([1, 0, 1]);
    expect(of(report, "AL000")).toMatchObject([{ severity: "info" }]);
    expect(of(report, "AL004")).toEqual([]);
  });

  it("loads meshopt files whose fallback buffer has no data", async () => {
    const gltf = await crate().gltf((json) => {
      json.extensionsUsed = json.extensionsRequired = ["EXT_meshopt_compression"];
      json.buffers.push({ byteLength: 4096 });
      for (const view of json.bufferViews) {
        view.extensions = { EXT_meshopt_compression: { buffer: 0, byteOffset: 0, byteLength: 16, byteStride: 4, count: 4, mode: "ATTRIBUTES" } };
        view.buffer = 1;
      }
    });
    const report = await lint("SM_Crate.gltf", gltf);
    expect(report.assets[0]!.stats!.triangles).toBe(12);
    expect(report.status).toBe("pass");
  });

  it("follows KTX2 textures and counts them as compressed VRAM", async () => {
    const dir = await tempDir({
      "SM_Crate.gltf": await crate().gltf((json) => {
        externalTexture("T_Crate_D.ktx2")(json);
        json.extensionsUsed = json.extensionsRequired = ["KHR_texture_basisu"];
        json.textures = [{ extensions: { KHR_texture_basisu: { source: 0 } } }];
      }),
      "T_Crate_D.ktx2": ktx2(1024, 1024),
    });
    // 1024 * 1024 * 4/3 fits in 2 MB; uncompressed it would need 5.3 MB.
    expect((await lintPath(dir, { budgets: { maxTextureVramBytes: 2 * 1024 ** 2 } })).findings).toEqual([]);
  });

  it("does not call quantization scale unapplied", async () => {
    const b = new ModelBuilder();
    const prim = b.primitive(box(), b.material("M_A"));
    const steps = box().positions.map((v) => Math.round((v + 0.5) * 100));
    prim.setAttribute("POSITION", b.accessor("VEC3", new Uint16Array(steps)));
    b.node("SM_Crate", b.mesh("SM_Crate", prim), { s: [0.01, 0.01, 0.01], t: [-0.5, -0.5, -0.5] });
    expect(codes(await lint("SM_Crate.glb", await b.glb()))).toEqual([]);
  });

  it("notes required extensions it does not know", async () => {
    const gltf = await crate().gltf((json) => (json.extensionsUsed = json.extensionsRequired = ["VENDOR_mystery"]));
    expect(of(await lint("SM_Crate.gltf", gltf), "AL000")[0]).toMatchObject({ severity: "info" });
  });

  it("sizes a skinned mesh by its joints, not its own node", async () => {
    const b = new ModelBuilder();
    b.skinnedBox("SK_Hero", b.material("M_Skin"));
    b.doc.getRoot().listNodes().find((node) => node.getSkin())!.setScale([100, 100, 100]);
    const report = await lint("SK_Hero.glb", await b.glb());
    expect(report.assets[0]!.stats!.size![1]).toBeCloseTo(1.8);
    expect(of(report, "AL002")).toEqual([]);
  });
});

describe("directory scan", () => {
  it("skips hidden folders and node_modules, and lists formats it cannot check", async () => {
    const dir = await tempDir({
      "props/SM_Crate.glb": await cleanCrate(),
      "props/SM_Old.fbx": "x",
      "notes.txt": "x",
      ".cache/bad.glb": "x",
      "node_modules/bad.glb": "x",
    });
    const report = await lintPath(dir);
    expect(report.assets.map((a) => a.file)).toEqual(["props/SM_Crate.glb"]);
    expect(report.skipped).toEqual(["props/SM_Old.fbx"]);
  });

  it.skipIf(process.platform === "win32")("terminates on a symlink cycle", async () => {
    const dir = await tempDir({ "SM_Crate.glb": await cleanCrate() });
    await mkdir(join(dir, "sub"));
    await symlink(dir, join(dir, "sub", "loop"));
    expect((await lintPath(dir)).summary.files).toBe(1);
  });

  it("strips control characters from names it reports", async () => {
    const b = new ModelBuilder();
    b.node("mesh_0", b.mesh("mesh_0", b.primitive(box([200, 1, 1]), b.material("M_A"))), { s: [2, 2, 2] }).setName("Evil\u001b[31m\nname");
    const dir = await tempDir();
    await writeFile(join(dir, "SM_A.glb"), await b.glb());
    const report = await lintPath(dir);
    expect(JSON.stringify(report)).toContain("Evil");
    expect(JSON.stringify(report)).not.toMatch(/\\u001b|\\n/);
  });
});
