/**
 * Synthetic broken assets. Everything is generated from code so that the repo never contains
 * third-party art; `npm run fixtures` writes the sets to examples/.
 */
import { deflateSync } from "node:zlib";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { crc32 } from "./crc32.js";
import { Document, type Material, type mat4, NodeIO, type Primitive, type vec3, type vec4 } from "@gltf-transform/core";

/** A solid 1-bit grayscale PNG: a few KB on disk at any resolution. */
export function png(width: number, height: number): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 1;
  const pixels = Buffer.alloc((Math.ceil(width / 8) + 1) * height);
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(pixels, { level: 9 })),
      chunk("IEND", new Uint8Array()),
    ]),
  );
}

export interface Geometry {
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
}

/** Axis-aligned box with its base on y = 0, wound counter-clockwise. */
export function box(size: vec3 = [1, 1, 1], offset: vec3 = [0, 0, 0]): Geometry {
  const geometry: Geometry = { positions: [], normals: [], uvs: [], indices: [] };
  const faces: [normal: vec3, u: vec3, v: vec3][] = [
    [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
    [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
    [[0, 1, 0], [1, 0, 0], [0, 0, -1]],
    [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
    [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
    [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
  ];
  for (const [n, u, v] of faces) {
    const first = geometry.positions.length / 3;
    for (const [s, t] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      for (let axis = 0; axis < 3; axis++) {
        const unit = (n[axis]! + u[axis]! * s + v[axis]! * t) / 2 + (axis === 1 ? 0.5 : 0);
        geometry.positions.push(unit * size[axis]! + offset[axis]!);
      }
      geometry.normals.push(...n);
      geometry.uvs.push((s + 1) / 2, (1 - t) / 2);
    }
    geometry.indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
  }
  return geometry;
}

/** Flat grid facing +Y with 2 * n * n triangles. */
export function grid(n: number): Geometry {
  const geometry: Geometry = { positions: [], normals: [], uvs: [], indices: [] };
  for (let z = 0; z <= n; z++) {
    for (let x = 0; x <= n; x++) {
      geometry.positions.push(x / n - 0.5, 0, z / n - 0.5);
      geometry.normals.push(0, 1, 0);
      geometry.uvs.push(x / n, z / n);
      if (x === n || z === n) continue;
      const i = z * (n + 1) + x;
      geometry.indices.push(i, i + n + 1, i + 1, i + 1, i + n + 1, i + n + 2);
    }
  }
  return geometry;
}

/** Reverses winding without touching normals. */
export function flipWinding(geometry: Geometry): Geometry {
  const indices = [...geometry.indices];
  for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2]!, indices[i + 1]!];
  return { ...geometry, indices };
}

/** Thin builder over a glTF-Transform document. */
export class ModelBuilder {
  readonly doc = new Document();
  private readonly buffer = this.doc.createBuffer();
  private readonly scene = this.doc.createScene("Export");

  constructor() {
    // Keep files byte-stable across glTF-Transform releases.
    this.doc.getRoot().getAsset().generator = "assetlint-fixtures";
  }

  material(name: string, setup?: (material: Material) => void): Material {
    const material = this.doc.createMaterial(name);
    setup?.(material);
    return material;
  }

  texture(name: string, image: Uint8Array) {
    return this.doc.createTexture(name).setImage(image).setMimeType("image/png");
  }

  accessor(type: "SCALAR" | "VEC2" | "VEC3" | "VEC4" | "MAT4", array: Float32Array | Uint16Array | Uint8Array) {
    return this.doc.createAccessor().setType(type).setArray(array as Float32Array<ArrayBuffer>).setBuffer(this.buffer);
  }

  primitive(geometry: Geometry, material?: Material | null, options: { uvs?: 0 | 1 | 2; normals?: boolean } = {}): Primitive {
    const { uvs = 1, normals = true } = options;
    const prim = this.doc
      .createPrimitive()
      .setAttribute("POSITION", this.accessor("VEC3", new Float32Array(geometry.positions)))
      .setIndices(this.accessor("SCALAR", new Uint16Array(geometry.indices)));
    if (normals) prim.setAttribute("NORMAL", this.accessor("VEC3", new Float32Array(geometry.normals)));
    const uv = uvs > 0 ? this.accessor("VEC2", new Float32Array(geometry.uvs)) : null;
    for (let set = 0; set < uvs; set++) prim.setAttribute(`TEXCOORD_${set}`, uv);
    if (material) prim.setMaterial(material);
    return prim;
  }

  mesh(name: string, ...primitives: Primitive[]) {
    const mesh = this.doc.createMesh(name);
    for (const prim of primitives) mesh.addPrimitive(prim);
    return mesh;
  }

  node(name: string, mesh?: ReturnType<ModelBuilder["mesh"]>, transform: { t?: vec3; r?: vec4; s?: vec3 } = {}) {
    const node = this.doc.createNode(name);
    if (mesh) node.setMesh(mesh);
    if (transform.t) node.setTranslation(transform.t);
    if (transform.r) node.setRotation(transform.r);
    if (transform.s) node.setScale(transform.s);
    this.scene.addChild(node);
    return node;
  }

  /** Skins a box to a two-bone chain. `weight` is the total weight per vertex; 1 is correct. */
  skinnedBox(name: string, material: Material, weight = 1, bones = 2) {
    const geometry = box([0.4, 1.8, 0.4]);
    const prim = this.primitive(geometry, material);
    const vertices = geometry.positions.length / 3;
    const joints = new Uint8Array(vertices * 4);
    const weights = new Float32Array(vertices * 4);
    for (let v = 0; v < vertices; v++) {
      joints[v * 4 + 1] = 1;
      weights[v * 4] = weight / 2;
      weights[v * 4 + 1] = weight / 2;
    }
    prim.setAttribute("JOINTS_0", this.accessor("VEC4", joints)).setAttribute("WEIGHTS_0", this.accessor("VEC4", weights));
    const skin = this.doc.createSkin(`${name}_Skeleton`);
    const identity: mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    let parent = this.node("Hips");
    skin.addJoint(parent);
    for (let i = 1; i < bones; i++) {
      const bone = this.doc.createNode(`Bone_${i}`);
      parent.addChild(bone);
      skin.addJoint(bone);
      parent = bone;
    }
    skin.setInverseBindMatrices(this.accessor("MAT4", new Float32Array(Array.from({ length: bones }, () => identity).flat())));
    this.node(name, this.mesh(name, prim)).setSkin(skin);
    return skin;
  }

  glb(): Promise<Uint8Array> {
    return new NodeIO().writeBinary(this.doc);
  }

  /** Self-contained .gltf JSON with the buffer inlined, open to hand-editing by `edit`. */
  async gltf(edit?: (json: any) => void): Promise<string> {
    const { json, resources } = await new NodeIO().writeJSON(this.doc, {});
    for (const buffer of json.buffers ?? []) {
      const bytes = resources[buffer.uri!];
      if (bytes) buffer.uri = `data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}`;
    }
    edit?.(json);
    return JSON.stringify(json);
  }
}

/** A 1 m crate that passes every rule in every preset and pack. */
export async function cleanCrate(): Promise<Uint8Array> {
  const b = new ModelBuilder();
  const material = b.material("M_Crate_Wood", (m) => m.setBaseColorTexture(b.texture("T_Crate_D", png(64, 64))));
  b.node("SM_Crate", b.mesh("SM_Crate", b.primitive(box(), material, { uvs: 2 })));
  return b.glb();
}

type Fixture = () => Uint8Array | string | Promise<Uint8Array | string>;

/** File name -> generator. The comment on each says which rule it exists to trip. */
export const brokenAssets: Record<string, Fixture> = {
  // AL001, AL009, UN003: 51,200 triangles from 100 copies of one 512-triangle tile.
  "SM_DenseTiles.glb": () => {
    const b = new ModelBuilder();
    const tile = b.mesh("SM_DenseTile", b.primitive(grid(16), b.material("M_Tile"), { uvs: 0 }));
    for (let i = 0; i < 100; i++) b.node("SM_DenseTile", tile, { t: [(i % 10) - 4.5, 0, Math.floor(i / 10) - 4.5] });
    return b.glb();
  },
  // AL002, UN001: centimeters exported as meters, through an unapplied node scale.
  "SM_GiantBarrel.glb": () => {
    const b = new ModelBuilder();
    b.node("SM_GiantBarrel", b.mesh("SM_GiantBarrel", b.primitive(box([0.6, 0.9, 0.6]), b.material("M_Barrel"))), { s: [100, 100, 100] });
    return b.glb();
  },
  // AL003: geometry left 12 m from its origin.
  "SM_FloatingPivot.glb": () => {
    const b = new ModelBuilder();
    b.node("SM_FloatingPivot", b.mesh("SM_FloatingPivot", b.primitive(box([1, 1, 1], [12, 0, 0]), b.material("M_Stone"))));
    return b.glb();
  },
  // AL004: every face wound inside-out.
  "SM_InsideOut.glb": () => {
    const b = new ModelBuilder();
    b.node("SM_InsideOut", b.mesh("SM_InsideOut", b.primitive(flipWinding(box()), b.material("M_Clay"))));
    return b.glb();
  },
  // AL005: textured but never unwrapped.
  "SM_NoUVs.glb": () => {
    const b = new ModelBuilder();
    const material = b.material("M_Painted", (m) => m.setBaseColorTexture(b.texture("T_Painted_D", png(64, 64))));
    b.node("SM_NoUVs", b.mesh("SM_NoUVs", b.primitive(box(), material, { uvs: 0 })));
    return b.glb();
  },
  // AL006: external image that was never delivered.
  "SM_MissingTexture.gltf": () => {
    const b = new ModelBuilder();
    b.node("SM_MissingTexture", b.mesh("SM_MissingTexture", b.primitive(box(), b.material("M_Lost"))));
    return b.gltf((json) => {
      json.images = [{ uri: "textures/T_Lost_D.png" }];
      json.textures = [{ source: 0 }];
      json.materials[0].pbrMetallicRoughness = { baseColorTexture: { index: 0 } };
    });
  },
  // AL006: 4K texture against a 2K budget (reported for webgl and the mobile presets).
  "T_Oversized_D.png": () => png(4096, 4096),
  // AL006 non-power-of-two, UN002 not divisible by 4, UE005 OpenGL normals, UE004 naming.
  "rock_normal_gl.png": () => png(300, 201),
  // AL008, UN003: raw AI export with default names and unmerged parts.
  "tripo_output (1).glb": () => {
    const b = new ModelBuilder();
    const material = b.material("Material.001");
    for (let i = 0; i < 3; i++) b.node(`mesh_${i}`, b.mesh(`mesh_${i}`, b.primitive(box([0.3, 0.3, 0.3], [(i - 1) * 0.35, 0, 0]), material)));
    return b.glb();
  },
  // AL009, UE002: nine slots, two with the same name and one without any.
  "SM_ManyMaterials.glb": () => {
    const b = new ModelBuilder();
    const names = ["M_Wood", "M_Iron", "M_Rope", "M_Cloth", "M_Brass", "M_Paint", "M_Glue", "M_Wood", ""];
    const prims = names.map((name, i) => {
      const g = grid(1);
      return b.primitive({ ...g, positions: g.positions.map((v, j) => (j % 3 === 1 ? i * 0.1 : v)) }, b.material(name), { uvs: 0 });
    });
    b.node("SM_ManyMaterials", b.mesh("SM_ManyMaterials", ...prims));
    return b.glb();
  },
  // AL010: skin weights sum to 0.6.
  "SK_BadRig.glb": () => {
    const b = new ModelBuilder();
    b.skinnedBox("SK_BadRig", b.material("M_Skin"), 0.6);
    return b.glb();
  },
  // UE001: alpha-blended glass on a Nanite target.
  "SM_GlassLamp.glb": () => {
    const b = new ModelBuilder();
    const glass = b.material("M_Glass", (m) => m.setAlphaMode("BLEND").setBaseColorFactor([1, 1, 1, 0.3]));
    b.node("SM_GlassLamp", b.mesh("SM_GlassLamp", b.primitive(box([0.3, 0.5, 0.3]), glass)));
    return b.glb();
  },
  // UE003: a hull for a mesh that does not exist (with a material), and a malformed prefix.
  "SM_BadCollision.glb": () => {
    const b = new ModelBuilder();
    const material = b.material("M_Pallet");
    b.node("SM_BadCollision", b.mesh("SM_BadCollision", b.primitive(box(), material)));
    b.node("UCX_OldName_01", b.mesh("UCX_OldName_01", b.primitive(box(), material)));
    b.node("ubx-SM_BadCollision", b.mesh("Hull", b.primitive(box(), material)));
    return b.glb();
  },
};

/**
 * A small game folder as an artist or AI tool might hand it over, for examples/broken-game.
 * Tuned for the default preset without packs; examples/broken-game/README.md lists the findings.
 */
export const brokenGame: Record<string, Fixture> = {
  // Clean: shows that a good asset stays quiet.
  "props/Crate.glb": cleanCrate,
  // AL002 twice: 90 m tall through a node scale of 100.
  "props/Barrel.glb": () => {
    const b = new ModelBuilder();
    b.node("Barrel", b.mesh("Barrel", b.primitive(box([0.6, 0.9, 0.6]), b.material("BarrelWood"))), { s: [100, 100, 100] });
    return b.glb();
  },
  // AL004: every face wound inside-out.
  "props/Bucket.glb": () => {
    const b = new ModelBuilder();
    b.node("Bucket", b.mesh("Bucket", b.primitive(flipWinding(box([0.4, 0.4, 0.4])), b.material("BucketTin"))));
    return b.glb();
  },
  // AL005: textured but never unwrapped.
  "props/Signpost.glb": () => {
    const b = new ModelBuilder();
    const material = b.material("SignPaint", (m) => m.setBaseColorTexture(b.texture("SignPaint", png(64, 64))));
    b.node("Signpost", b.mesh("Signpost", b.primitive(box([0.8, 1.6, 0.1]), material, { uvs: 0 })));
    return b.glb();
  },
  // AL006: points at an image that was never delivered.
  "props/Mailbox.gltf": () => {
    const b = new ModelBuilder();
    b.node("Mailbox", b.mesh("Mailbox", b.primitive(box([0.3, 0.5, 0.3]), b.material("MailboxTin"))));
    return b.gltf((json) => {
      json.images = [{ uri: "../textures/Mailbox.png" }];
      json.textures = [{ source: 0 }];
      json.materials[0].pbrMetallicRoughness = { baseColorTexture: { index: 0 } };
    });
  },
  // AL008 twice: default file name and default object name.
  "props/tripo_output (1).glb": () => {
    const b = new ModelBuilder();
    b.node("mesh_0", b.mesh("mesh_0", b.primitive(box([0.4, 0.4, 0.4]), b.material("Clay"))));
    return b.glb();
  },
  // AL010: skin weights sum to 0.6.
  "characters/Goblin.glb": () => {
    const b = new ModelBuilder();
    b.skinnedBox("Goblin", b.material("GoblinSkin"), 0.6);
    return b.glb();
  },
  // AL006: 4K against a 2K budget.
  "textures/Grass.png": () => png(4096, 4096),
  // AL006 non-power-of-two, AL008 space in the name.
  "textures/rock wall.png": () => png(300, 201),
};

export async function writeAssets(directory: string, assets: Record<string, Fixture>): Promise<void> {
  for (const [name, create] of Object.entries(assets)) {
    const path = join(directory, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, await create());
  }
}
