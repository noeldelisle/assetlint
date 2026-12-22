import { readFile, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { type Accessor, type GLTF, type JSONDocument, Logger, PlatformIO, Verbosity } from "@gltf-transform/core";
import { errorMessage } from "../core/errors.js";
import { boundsOf, IDENTITY, multiply, summarizeScene } from "../core/geometry.js";
import type {
  AssetModel,
  Bounds,
  MaterialInfo,
  NodeInfo,
  PrimitiveInfo,
  TextureInfo,
  TextureSlot,
  Vec3,
} from "../core/types.js";
import { inspectImage } from "./texture-loader.js";
import type { AssetLoader } from "./types.js";

const MESHOPT = ["EXT_meshopt_compression", "KHR_meshopt_compression"];
const DRACO = "KHR_draco_mesh_compression";
/** Extensions that move a texture's image index out of `texture.source`. */
const TEXTURE_SOURCES = ["KHR_texture_basisu", "EXT_texture_webp", "EXT_texture_avif"];
/** Required extensions whose effect on linting is handled here or is purely visual. */
const UNDERSTOOD = /^(KHR_materials_|KHR_mesh_quantization$|KHR_texture_transform$|KHR_lights_punctual$)/;

/** Local-only reader. Failures are recorded, not thrown, so a missing image can become a finding. */
class LocalIO extends PlatformIO {
  readonly externals = new Map<string, Uint8Array>();
  readonly failures = new Map<string, string>();

  constructor(private readonly mainPath: string) {
    super();
    this.setLogger(new Logger(Verbosity.SILENT));
  }

  protected override dirname(uri: string): string {
    return dirname(uri);
  }

  protected override resolve(base: string, uri: string): string {
    return resolveUri(base, uri).path;
  }

  protected override readURI(uri: string, type: "view"): Promise<Uint8Array<ArrayBuffer>>;
  protected override readURI(uri: string, type: "text"): Promise<string>;
  protected override async readURI(uri: string, type: "view" | "text"): Promise<Uint8Array<ArrayBuffer> | string> {
    if (type === "text") return readFile(uri, "utf8");
    if (uri === this.mainPath) return new Uint8Array(await readFile(uri));
    try {
      const problem = resolveUri(dirname(this.mainPath), uri).problem;
      if (problem) throw new Error(problem);
      // Refuse devices and pipes: an asset must not be able to hang the linter.
      if (!(await stat(uri)).isFile()) throw new Error("not a regular file");
      const bytes = new Uint8Array(await readFile(uri));
      this.externals.set(uri, bytes);
      return bytes;
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
      this.failures.set(uri, missing ? "file not found" : errorMessage(error));
      return new Uint8Array();
    }
  }
}

/** Resolves a glTF URI to a path, or to an opaque key plus the reason it is not loadable. */
function resolveUri(base: string, uri: string): { path: string; problem?: string } {
  if (/^[a-z][a-z0-9+.-]+:/i.test(uri)) return { path: uri, problem: "remote URIs are not fetched (offline-first)" };
  let decoded = uri;
  try {
    decoded = decodeURIComponent(uri);
  } catch {
    // Not percent-encoded; use it verbatim.
  }
  return { path: isAbsolute(decoded) ? decoded : resolve(base, decoded) };
}

function denormalize(accessor: Accessor | null): ArrayLike<number> | undefined {
  const array = accessor?.getArray();
  if (!accessor || !array) return undefined;
  if (!accessor.getNormalized()) return array;
  const size = accessor.getElementSize();
  const out = new Float32Array(array.length);
  const element: number[] = [];
  for (let i = 0; i < accessor.getCount(); i++) {
    accessor.getElement(i, element);
    for (let j = 0; j < size; j++) out[i * size + j] = element[j]!;
  }
  return out;
}

/** Bounds from the accessor's declared min/max, for geometry that cannot be decoded. */
function declaredBounds(def: GLTF.IAccessor | undefined): Bounds | undefined {
  if (def?.min?.length !== 3 || def.max?.length !== 3) return undefined;
  const divisor = def.normalized ? ({ 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }[def.componentType as number] ?? 1) : 1;
  return { min: def.min.map((v) => v / divisor) as Vec3, max: def.max.map((v) => v / divisor) as Vec3 };
}

function triangleCount(mode: number, elements: number): number {
  if (mode === 4) return Math.floor(elements / 3);
  return mode === 5 || mode === 6 ? Math.max(0, elements - 2) : 0;
}

/**
 * `@gltf-transform/core` rejects unknown required extensions. Rewrite the JSON so that everything
 * except compressed vertex payloads still loads, and report what was given up.
 */
function relaxExtensions(json: GLTF.IGLTF, notes: string[]): void {
  const compressedViews = new Set<number>();
  json.bufferViews?.forEach((view, index) => {
    const meshopt = MESHOPT.map((name) => view.extensions?.[name]).find(Boolean) as GLTF.IBufferView | undefined;
    if (!meshopt) return;
    compressedViews.add(index);
    // Point at the compressed bytes: the fallback buffer has no data behind it.
    view.buffer = meshopt.buffer;
    view.byteOffset = meshopt.byteOffset ?? 0;
    view.byteLength = meshopt.byteLength;
    delete view.byteStride;
  });
  for (const accessor of json.accessors ?? []) {
    if (accessor.bufferView !== undefined && compressedViews.has(accessor.bufferView)) {
      delete accessor.bufferView;
      delete accessor.sparse;
    }
  }
  for (const texture of json.textures ?? []) {
    for (const name of TEXTURE_SOURCES) {
      const source = (texture.extensions?.[name] as { source?: number } | undefined)?.source;
      if (source !== undefined) texture.source = source;
    }
  }
  const handled = new Set([...MESHOPT, DRACO, ...TEXTURE_SOURCES]);
  for (const name of json.extensionsRequired ?? []) {
    if (!handled.has(name) && !UNDERSTOOD.test(name)) {
      notes.push(`Requires glTF extension "${name}", which assetlint does not interpret.`);
    }
  }
  json.extensionsRequired = [];
}

function collectTextureSlots(value: unknown, json: GLTF.IGLTF, out: TextureSlot[] = []): TextureSlot[] {
  if (!value || typeof value !== "object") return out;
  for (const [key, child] of Object.entries(value)) {
    if (key === "extras") continue;
    if (key.endsWith("Texture") && typeof child?.index === "number") {
      const source = json.textures?.[child.index]?.source;
      const texCoord = child.extensions?.KHR_texture_transform?.texCoord ?? child.texCoord ?? 0;
      out.push({ slot: key, texCoord, ...(source !== undefined && { textureIndex: source }) });
    } else {
      collectTextureSlots(child, json, out);
    }
  }
  return out;
}

function readMaterials(json: GLTF.IGLTF): MaterialInfo[] {
  return (json.materials ?? []).map((def) => ({
    name: def.name ?? "",
    alphaMode: (def.alphaMode ?? "OPAQUE") as MaterialInfo["alphaMode"],
    transmissive: ((def.extensions?.KHR_materials_transmission as { transmissionFactor?: number })?.transmissionFactor ?? 0) > 0,
    unlit: !!def.extensions?.KHR_materials_unlit,
    textures: collectTextureSlots(def, json),
  }));
}

export const gltfLoader: AssetLoader = {
  id: "gltf",
  extensions: [".glb", ".gltf"],
  async load(path, file): Promise<AssetModel> {
    const io = new LocalIO(path);
    const notes: string[] = [];
    const jsonDoc: JSONDocument = await io.readAsJSON(path);
    const { json } = jsonDoc;
    const base = dirname(path);

    for (const { uri } of json.buffers ?? []) {
      const failure = uri && io.failures.get(resolveUri(base, uri).path);
      if (failure) throw new Error(`external buffer "${uri}" could not be read: ${failure}`);
    }
    const imageUris = (json.images ?? []).map(({ uri }) => (uri && !/^data:|^__/.test(uri) ? uri : undefined));

    relaxExtensions(json, notes);
    const root = (await io.readJSON(jsonDoc)).getRoot();

    const textures = root.listTextures().map((texture, index): TextureInfo => {
      const uri = imageUris[index];
      const name = texture.getName() || (uri ? basename(uri) : "");
      if (!uri) return { name, missing: false, ...inspectImage(texture.getImage() ?? new Uint8Array()) };
      const target = resolveUri(base, uri).path;
      const failure = io.failures.get(target);
      if (failure) return { name, uri, missing: true, error: failure };
      return { name, uri, path: target, missing: false, ...inspectImage(io.externals.get(target)!) };
    });

    const compressed = json.extensionsUsed?.some((name) => name === DRACO || MESHOPT.includes(name)) ?? false;
    // glTF-Transform returns zeros for an accessor without data, which must not be read as geometry.
    const available = (index: number | undefined) => {
      const def = index === undefined ? undefined : json.accessors?.[index];
      return !!def && !(compressed && def.bufferView === undefined);
    };
    let geometryDecoded = true;
    const meshes = root.listMeshes().map((mesh, meshIndex) => ({
      name: mesh.getName(),
      primitives: mesh.listPrimitives().map((prim, primIndex): PrimitiveInfo => {
        const def = json.meshes![meshIndex]!.primitives[primIndex]!;
        const positionDef = json.accessors?.[def.attributes.POSITION!];
        const attribute = (semantic: string) => (available(def.attributes[semantic]) ? prim.getAttribute(semantic) : null);
        const positions = denormalize(attribute("POSITION"));
        const indices = (available(def.indices) && prim.getIndices()?.getArray()) || undefined;
        // Triangles without their index buffer are meaningless, so positions alone do not count.
        const decoded = !!positions && (def.indices === undefined || !!indices);
        if (positionDef && !decoded) geometryDecoded = false;
        const mode = prim.getMode();
        const count = (def.indices === undefined ? positionDef : json.accessors?.[def.indices])?.count ?? 0;
        const sets = (semantic: string, read: (a: Accessor | null) => ArrayLike<number> | null | undefined) =>
          [0, 1, 2, 3].map((set) => read(attribute(`${semantic}_${set}`))).filter((data) => data != null);
        const normals = denormalize(attribute("NORMAL"));
        const bounds = positions ? boundsOf(positions) : declaredBounds(positionDef);
        return {
          triangles: triangleCount(mode, count),
          isTriangles: mode === 4,
          attributes: Object.keys(def.attributes),
          quantized: positionDef !== undefined && positionDef.componentType !== 5126,
          joints: sets("JOINTS", (accessor) => accessor?.getArray()),
          weights: sets("WEIGHTS", denormalize),
          ...(def.material !== undefined && { materialIndex: def.material }),
          ...(bounds && { bounds }),
          ...(decoded && { positions }),
          ...(normals && { normals }),
          ...(indices && { indices }),
        };
      }),
    }));
    if (!geometryDecoded) {
      notes.push(
        "Vertex data is compressed (Draco/meshopt), so normals, winding, pivot and skin weights were only partly verified. Lint the uncompressed source export for full coverage.",
      );
    }

    const nodes: NodeInfo[] = root.listNodes().map((node, index) => ({
      name: node.getName(),
      children: json.nodes![index]!.children ?? [],
      translation: node.getTranslation(),
      rotation: node.getRotation(),
      scale: node.getScale(),
      worldMatrix: IDENTITY,
      ...(json.nodes![index]!.mesh !== undefined && { meshIndex: json.nodes![index]!.mesh! }),
      ...(json.nodes![index]!.skin !== undefined && { skinIndex: json.nodes![index]!.skin! }),
    }));
    nodes.forEach((node, index) => {
      for (const child of node.children) nodes[child]!.parent = index;
    });
    const gltfNodes = root.listNodes();
    const world = gltfNodes.map((_, index) => {
      let matrix: number[] = IDENTITY;
      const seen = new Set<number>();
      for (let at: number | undefined = index; at !== undefined; at = nodes[at]!.parent) {
        if (seen.has(at)) throw new Error("node hierarchy contains a cycle");
        seen.add(at);
        matrix = multiply(gltfNodes[at]!.getMatrix(), matrix);
      }
      return matrix;
    });
    const skins = root.listSkins();
    nodes.forEach((node, index) => {
      node.worldMatrix = world[index]!;
      if (node.skinIndex === undefined) return;
      // glTF ignores a skinned node's own transform: joints place the mesh. At bind pose every
      // joint gives the same matrix, so the first one is enough to size the asset.
      const joint = json.skins![node.skinIndex]!.joints[0];
      const inverseBind = skins[node.skinIndex]!.getInverseBindMatrices();
      if (joint === undefined) return;
      node.worldMatrix = inverseBind?.getArray()
        ? multiply(world[joint]!, inverseBind.getElement(0, []))
        : world[joint]!;
    });

    const fileBytes = (await stat(path)).size;
    const externalBytes = [...io.externals.values()].reduce((sum, bytes) => sum + bytes.byteLength, 0);
    return {
      kind: "model",
      path,
      file,
      fileBytes,
      totalBytes: fileBytes + externalBytes,
      dependencies: [...io.externals.keys()],
      scene: summarizeScene({
        nodes,
        meshes,
        materials: readMaterials(json),
        skins: skins.map((skin) => ({ name: skin.getName(), jointCount: skin.listJoints().length })),
        geometryDecoded,
      }),
      textures,
      notes,
    };
  },
};
