import type { Bounds, NodeInfo, PrimitiveInfo, SceneInfo, SceneStats, Vec3 } from "./types.js";

export const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Column-major a * b. */
export function multiply(a: ArrayLike<number>, b: ArrayLike<number>): number[] {
  const out = new Array<number>(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row]! * b[col * 4 + k]!;
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

/** Column-major translation * rotation * scale. */
function compose([tx, ty, tz]: Vec3, [x, y, z, w]: NodeInfo["rotation"], [sx, sy, sz]: Vec3): number[] {
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

export function unionBounds(a: Bounds | undefined, b: Bounds | undefined): Bounds | undefined {
  if (!a || !b) return a ?? b;
  return {
    min: a.min.map((v, i) => Math.min(v, b.min[i]!)) as Vec3,
    max: a.max.map((v, i) => Math.max(v, b.max[i]!)) as Vec3,
  };
}

/** Bounds of the finite positions, or undefined when there are none. */
export function boundsOf(positions: ArrayLike<number>): Bounds | undefined {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const v = positions[i]!;
    if (!Number.isFinite(v)) continue;
    const axis = i % 3;
    if (v < min[axis]!) min[axis] = v;
    if (v > max[axis]!) max[axis] = v;
  }
  return min.every(Number.isFinite) && max.every(Number.isFinite) ? { min, max } : undefined;
}

export function transformBounds({ min, max }: Bounds, m: ArrayLike<number>): Bounds {
  const outMin: Vec3 = [m[12]!, m[13]!, m[14]!];
  const outMax: Vec3 = [m[12]!, m[13]!, m[14]!];
  for (let col = 0; col < 3; col++) {
    for (let row = 0; row < 3; row++) {
      const a = m[col * 4 + row]! * min[col]!;
      const b = m[col * 4 + row]! * max[col]!;
      outMin[row]! += Math.min(a, b);
      outMax[row]! += Math.max(a, b);
    }
  }
  return { min: outMin, max: outMax };
}

export function sizeOf({ min, max }: Bounds): Vec3 {
  return [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
}

export function isUnitScale(scale: Vec3, tolerance = 1e-3): boolean {
  return scale.every((s) => Math.abs(s - 1) <= tolerance);
}

/** Exact Unreal collision prefixes: convex, box, sphere, capsule. */
export const COLLISION_PREFIX = /^(UCX|UBX|USP|UCP)_/;

export function nodeLabel(scene: SceneInfo, node: NodeInfo): string {
  return node.name || (node.meshIndex === undefined ? "" : (scene.meshes[node.meshIndex]?.name ?? ""));
}

export function isCollisionNode(scene: SceneInfo, node: NodeInfo): boolean {
  const mesh = node.meshIndex === undefined ? undefined : scene.meshes[node.meshIndex];
  return !!mesh && (COLLISION_PREFIX.test(node.name) || COLLISION_PREFIX.test(mesh.name));
}

/** Nodes that draw something: they have a mesh and are not collision hulls. */
export function renderNodes(scene: SceneInfo): NodeInfo[] {
  return scene.nodes.filter((node) => node.meshIndex !== undefined && !isCollisionNode(scene, node));
}

/** Meshes drawn at least once, each listed once however often it is instanced. */
export function renderMeshes(scene: SceneInfo) {
  return [...new Set(renderNodes(scene).map((node) => node.meshIndex!))].map((index) => scene.meshes[index]!);
}

export function usedMaterialIndices(scene: SceneInfo): number[] {
  const used = new Set<number>();
  for (const mesh of renderMeshes(scene)) {
    for (const prim of mesh.primitives) if (prim.materialIndex !== undefined) used.add(prim.materialIndex);
  }
  return [...used].sort((a, b) => a - b);
}

export function meshBounds(primitives: PrimitiveInfo[]): Bounds | undefined {
  return primitives.reduce<Bounds | undefined>((acc, prim) => unionBounds(acc, prim.bounds), undefined);
}

/** Marks each vertex that belongs to a triangle with area, i.e. one that can appear on screen. */
export function visibleVertices(prim: PrimitiveInfo): Uint8Array {
  const p = prim.positions!;
  const visible = new Uint8Array(p.length / 3);
  for (let t = 0; t < prim.triangles; t++) {
    const [a, b, c] = [0, 1, 2].map((k) => (prim.indices ? prim.indices[t * 3 + k]! : t * 3 + k)) as Vec3;
    const [ux, uy, uz] = [0, 1, 2].map((axis) => p[b * 3 + axis]! - p[a * 3 + axis]!) as Vec3;
    const [vx, vy, vz] = [0, 1, 2].map((axis) => p[c * 3 + axis]! - p[a * 3 + axis]!) as Vec3;
    if (Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) === 0) continue;
    visible[a] = visible[b] = visible[c] = 1;
  }
  return visible;
}

/** Derives bounds and budget numbers. Loaders call this once after filling in the scene graph. */
export function summarizeScene(scene: Omit<SceneInfo, "bounds" | "stats">): SceneInfo {
  const full: SceneInfo = { ...scene, stats: {} };
  let bounds: Bounds | undefined;
  let triangles = 0;
  let drawCalls = 0;
  for (const node of renderNodes(full)) {
    const { primitives } = full.meshes[node.meshIndex!]!;
    const local = meshBounds(primitives);
    if (local) bounds = unionBounds(bounds, transformBounds(local, node.worldMatrix));
    for (const prim of primitives) triangles += prim.triangles;
    drawCalls += primitives.length;
  }
  const stats: SceneStats = {
    triangles,
    drawCalls,
    materials: usedMaterialIndices(full).length,
    bones: full.skins.reduce((most, skin) => Math.max(most, skin.jointCount), 0),
    skinned: full.nodes.some((node) => node.skinIndex !== undefined),
    ...(bounds && { size: sizeOf(bounds) }),
  };
  return { ...full, stats, ...(bounds && { bounds }) };
}

/** World size of the scene if the given nodes had scale 1, 1, 1. */
export function sizeWithScaleReset(scene: SceneInfo, reset: ReadonlySet<NodeInfo>): Vec3 | undefined {
  const world = (node: NodeInfo): number[] => {
    const local = compose(node.translation, node.rotation, reset.has(node) ? [1, 1, 1] : node.scale);
    return node.parent === undefined ? local : multiply(world(scene.nodes[node.parent]!), local);
  };
  let bounds: Bounds | undefined;
  for (const node of renderNodes(scene)) {
    const local = meshBounds(scene.meshes[node.meshIndex!]!.primitives);
    // Joints place a skinned mesh, so its own node chain says nothing about its size.
    if (local) bounds = unionBounds(bounds, transformBounds(local, node.skinIndex === undefined ? world(node) : node.worldMatrix));
  }
  return bounds && sizeOf(bounds);
}

export interface WindingReport {
  /** Triangles with usable area and vertex normals. */
  compared: number;
  /** Of those, how many wind against their own vertex normals. */
  opposed: number;
  /** The surface is watertight, consistently wound and encloses negative volume. */
  insideOut: boolean;
}

/** Above this, the watertight test is skipped to bound memory; the normal test still runs. */
const MAX_WATERTIGHT_TRIANGLES = 1_000_000;

export function analyzeWinding(prims: PrimitiveInfo[]): WindingReport {
  const report: WindingReport = { compared: 0, opposed: 0, insideOut: false };
  const usable = prims.filter((prim) => prim.isTriangles && prim.positions);
  const total = usable.reduce((sum, prim) => sum + prim.triangles, 0);
  const watertightTest = total > 0 && total <= MAX_WATERTIGHT_TRIANGLES;

  // Weld by position: UV and normal seams duplicate vertices without opening the surface.
  const welded = new Map<string, number>();
  const edges = new Map<number, number>();
  const weld = (p: ArrayLike<number>, i: number): number => {
    const key = `${Math.fround(p[i * 3]!)},${Math.fround(p[i * 3 + 1]!)},${Math.fround(p[i * 3 + 2]!)}`;
    let id = welded.get(key);
    if (id === undefined) welded.set(key, (id = welded.size));
    return id;
  };
  let consistent = true;
  let volume = 0;

  for (const prim of usable) {
    const p = prim.positions!;
    const n = prim.normals;
    for (let t = 0; t < prim.triangles; t++) {
      const a = prim.indices ? prim.indices[t * 3]! : t * 3;
      const b = prim.indices ? prim.indices[t * 3 + 1]! : t * 3 + 1;
      const c = prim.indices ? prim.indices[t * 3 + 2]! : t * 3 + 2;
      const ax = p[a * 3]!, ay = p[a * 3 + 1]!, az = p[a * 3 + 2]!;
      const bx = p[b * 3]!, by = p[b * 3 + 1]!, bz = p[b * 3 + 2]!;
      const cx = p[c * 3]!, cy = p[c * 3 + 1]!, cz = p[c * 3 + 2]!;
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;

      if (n && fx * fx + fy * fy + fz * fz > 0) {
        const nx = n[a * 3]! + n[b * 3]! + n[c * 3]!;
        const ny = n[a * 3 + 1]! + n[b * 3 + 1]! + n[c * 3 + 1]!;
        const nz = n[a * 3 + 2]! + n[b * 3 + 2]! + n[c * 3 + 2]!;
        const dot = fx * nx + fy * ny + fz * nz;
        if (dot !== 0 && Number.isFinite(dot)) {
          report.compared++;
          if (dot < 0) report.opposed++;
        }
      }

      if (watertightTest && consistent) {
        const ids = [weld(p, a), weld(p, b), weld(p, c)] as const;
        if (ids[0] === ids[1] || ids[1] === ids[2] || ids[0] === ids[2]) continue;
        volume += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
        for (let e = 0; e < 3; e++) {
          const from = ids[e]!;
          const to = ids[(e + 1) % 3]!;
          // +1 one way, -1 the other: a watertight, consistent surface cancels to zero.
          const key = Math.min(from, to) * 0x4000000 + Math.max(from, to);
          const next = (edges.get(key) ?? 0) + (from < to ? 1 : -1);
          if (Math.abs(next) > 1) consistent = false;
          edges.set(key, next);
        }
      }
    }
  }
  report.insideOut =
    watertightTest && consistent && edges.size > 0 && volume < 0 && [...edges.values()].every((v) => v === 0);
  return report;
}
