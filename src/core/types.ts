/** Severity as it appears in a report. `info` never affects status or exit codes. */
export type Severity = "error" | "warn" | "info";
export type Status = "pass" | "warn" | "fail";
export type PackName = "unity" | "unreal";
export type PresetName = "webgl" | "unity-mobile" | "unity-pc" | "unreal-nanite" | "unreal-mobile";
export type Vec3 = [number, number, number];

export interface Finding {
  /** Path relative to the lint root, `/`-separated. `.` means the whole folder. */
  file: string;
  ruleId: string;
  severity: Severity;
  actual: string;
  expected: string;
  /** Imperative instruction an artist or coding agent can act on directly. */
  fixHint: string;
}

export interface Bounds {
  min: Vec3;
  max: Vec3;
}

export interface PrimitiveInfo {
  /** Triangle count; 0 for points and lines. */
  triangles: number;
  isTriangles: boolean;
  materialIndex?: number;
  /** Attribute semantics present, e.g. `POSITION`, `TEXCOORD_0`. */
  attributes: string[];
  bounds?: Bounds;
  /** Positions use integer storage, so a non-unit node scale is expected dequantization. */
  quantized: boolean;
  /** Decoded vertex data. Undefined when absent or when `SceneInfo.geometryDecoded` is false. */
  positions?: ArrayLike<number>;
  normals?: ArrayLike<number>;
  indices?: ArrayLike<number>;
  /** Four influences per vertex, one array per `JOINTS_n` / `WEIGHTS_n` set. */
  joints?: ArrayLike<number>[];
  weights?: ArrayLike<number>[];
}

export interface MeshInfo {
  name: string;
  primitives: PrimitiveInfo[];
}

export interface NodeInfo {
  name: string;
  parent?: number;
  children: number[];
  meshIndex?: number;
  skinIndex?: number;
  translation: Vec3;
  /** Quaternion, xyzw. */
  rotation: [number, number, number, number];
  scale: Vec3;
  /** Column-major 4x4. For skinned nodes this is the bind-pose skinning matrix. */
  worldMatrix: number[];
}

export interface TextureSlot {
  /** glTF-style slot name, e.g. `normalTexture`. */
  slot: string;
  textureIndex?: number;
  texCoord: number;
}

export interface MaterialInfo {
  name: string;
  alphaMode: "OPAQUE" | "MASK" | "BLEND";
  /** Refractive/transmissive materials are translucent regardless of alphaMode. */
  transmissive: boolean;
  unlit: boolean;
  textures: TextureSlot[];
}

export interface SkinInfo {
  name: string;
  jointCount: number;
}

export interface TextureInfo {
  name: string;
  /** Absolute path, when the texture is its own file on disk. */
  path?: string;
  /** The URI as authored, for external references. */
  uri?: string;
  missing: boolean;
  /** Why the image could not be read, when it exists but is not decodable. */
  error?: string;
  width?: number;
  height?: number;
  format?: string;
  bytes?: number;
}

/** Numbers budget rules need. Undefined means "unknown", and the rule stays silent. */
export interface SceneStats {
  triangles?: number;
  drawCalls?: number;
  materials?: number;
  bones?: number;
  skinned?: boolean;
  /** World-space size in meters. */
  size?: Vec3;
}

export interface SceneInfo {
  nodes: NodeInfo[];
  meshes: MeshInfo[];
  materials: MaterialInfo[];
  skins: SkinInfo[];
  bounds?: Bounds;
  stats: SceneStats;
  /** False when vertex data is compressed with a codec assetlint does not decode. */
  geometryDecoded: boolean;
}

/** Engine-neutral description of one asset. Loaders produce it; rules only ever read it. */
export interface AssetModel {
  kind: "model" | "texture";
  /** Absolute path (or the declared name, for metadata-only assets). */
  path: string;
  /** Path relative to the lint root, `/`-separated. */
  file: string;
  fileBytes?: number;
  /** `fileBytes` plus every external buffer and texture the file pulls in. */
  totalBytes?: number;
  /** Absolute paths of external files this asset depends on. */
  dependencies: string[];
  scene?: SceneInfo;
  textures: TextureInfo[];
  /** Things the loader could not verify. Surfaced as `info` findings. */
  notes: string[];
}

export interface AssetReport {
  file: string;
  kind: "model" | "texture" | "unknown";
  status: Status;
  fileBytes?: number;
  stats?: SceneStats;
}

export interface Report {
  tool: "assetlint";
  version: string;
  preset: string;
  packs: PackName[];
  strict: boolean;
  status: Status;
  summary: { files: number; errors: number; warnings: number; infos: number; skipped: number };
  assets: AssetReport[];
  findings: Finding[];
  /** Asset files that were found but have no loader yet (e.g. `.fbx`). They were NOT checked. */
  skipped: string[];
}
