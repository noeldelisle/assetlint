import type { Budgets } from "../core/config.js";
import {
  analyzeWinding,
  isUnitScale,
  meshBounds,
  nodeLabel,
  renderMeshes,
  renderNodes,
  sizeOf,
  sizeWithScaleReset,
  visibleVertices,
} from "../core/geometry.js";
import { isDefaultName, suggestName } from "../core/naming.js";
import { fileStem, formatBytes, formatCount, listNames, plural, quoteName, round } from "../core/text.js";
import type { Bounds, NodeInfo, PrimitiveInfo, SceneInfo, TextureInfo } from "../core/types.js";
import { sceneCheck, type Rule, type RuleFinding } from "./types.js";

/** Share of triangles allowed to disagree with their normals (thin, heavily smoothed edges). */
const FLIPPED_TOLERANCE = 0.05;
/** Pivot distance allowed, as a share of the bounding-box diagonal. A corner pivot stays legal. */
const PIVOT_TOLERANCE = 0.5;
const SMALL_PROP_METERS = 1;

export const formatSize = (size: readonly number[]) => `${size.map((v) => round(v)).join(" x ")} m`;

/** Factor that brings a mis-scaled asset back in range, if a common unit mix-up explains it. */
export function unitFactor(longest: number, min: number, max: number): number | undefined {
  // Prop-sized targets only: "in range" alone would accept almost any factor.
  const plausible = (v: number) => v >= Math.max(min, 0.1) && v <= Math.min(max, 20);
  const factors = longest > max ? [0.01, 0.001, 0.0254] : [100, 1000];
  return factors.find((factor) => plausible(longest * factor));
}

export interface SizeProblem {
  size: readonly number[];
  longest: number;
  /** Set when a common unit mix-up explains the size: multiply by this to fix it. */
  factor?: number;
  /** Set when an unapplied node scale is itself the unit mistake. Applying it would make the mistake permanent. */
  resetHint?: string;
}

/** Why the rendered size is out of range, or undefined when it is in range or unknown. Shared so that packs give the same advice. */
export function sizeProblem(scene: SceneInfo, { minSizeMeters: min, maxSizeMeters: max }: Budgets): SizeProblem | undefined {
  const { size } = scene.stats;
  if (!size) return undefined;
  const longest = Math.max(...size);
  if (longest <= max && longest >= min) return undefined;
  const factor = unitFactor(longest, min, max);
  if (!factor) return { size, longest };
  const scaled = unappliedScales(scene);
  const suspicious = scaled.some(({ scale }) => scale.every((s) => Math.abs(s * factor - 1) < 0.01));
  // A matching scale can also be innocent, e.g. 100 under a 0.01 parent, so check that a reset really fixes the size.
  const resetSize = suspicious && sizeWithScaleReset(scene, new Set(scaled));
  const resetLongest = resetSize ? Math.max(...resetSize) : NaN;
  return {
    size,
    longest,
    factor,
    ...(resetLongest >= min && resetLongest <= max && {
      resetHint: `The node scale causes this: reset it to 1, 1, 1 instead of applying it, which brings the longest side to about ${round(resetLongest)} m, then re-export.`,
    }),
  };
}

const triangleBudget: Rule = {
  id: "AL001-triangle-budget",
  severity: "error",
  description: "Triangles drawn by the asset exceed the preset budget.",
  check: sceneCheck((scene, { budgets, preset }) => {
    const triangles = scene.stats.triangles;
    if (triangles === undefined || triangles <= budgets.maxTriangles) return [];
    const ratio = round(budgets.maxTriangles / triangles, 3);
    const copies = new Map<number, number>();
    for (const { meshIndex } of renderNodes(scene)) copies.set(meshIndex!, (copies.get(meshIndex!) ?? 0) + 1);
    const heaviest = [...copies]
      .map(([index, count]) => {
        const mesh = scene.meshes[index]!;
        const each = mesh.primitives.reduce((sum, prim) => sum + prim.triangles, 0);
        return { name: mesh.name, count, each, total: each * count };
      })
      .sort((a, b) => b.total - a.total)[0];
    const start = heaviest
      ? ` Start with ${quoteName(heaviest.name)} (${heaviest.count > 1 ? `${heaviest.count} copies of ` : ""}${plural(heaviest.each, "triangle")}).`
      : "";
    return [
      {
        actual: plural(triangles, "triangle"),
        expected: `<= ${formatCount(budgets.maxTriangles)} triangles (${preset.name})`,
        fixHint: `Decimate to about ${ratio * 100 < 1 ? "<1" : Math.floor(ratio * 100)}% of the current triangles (Blender: Decimate modifier, Collapse, ratio ${ratio}) and bake the lost detail into a normal map.${start}`,
      },
    ];
  }),
};

const scaleBounds: Rule = {
  id: "AL002-scale-bounds",
  severity: "error",
  description: "Asset size is implausible (unit mismatch) or node scale was never applied.",
  check: sceneCheck((scene, { budgets }) => {
    const findings: RuleFinding[] = [];
    const { minSizeMeters: min, maxSizeMeters: max } = budgets;
    const problem = sizeProblem(scene, budgets);
    if (problem) {
      const { size, longest, factor, resetHint } = problem;
      findings.push({
        actual: `${formatSize(size)} (longest side ${round(longest)} m)`,
        expected: `longest side between ${min} m and ${max} m`,
        fixHint:
          resetHint ??
          (factor
            ? `Looks like a unit mismatch: scale the mesh by ${factor} (to about ${round(longest * factor)} m), apply the transform and re-export in meters.`
            : `Resize the mesh to its real-world size in meters, apply the transform and re-export. If the size is intentional, raise budgets.${longest > max ? "maxSizeMeters" : "minSizeMeters"} in the config.`),
      });
    }
    const broken = renderMeshes(scene).filter((mesh) =>
      mesh.primitives.some((prim) => prim.positions && hasNonFinite(prim.positions)),
    );
    if (broken.length) {
      findings.push({
        actual: `NaN or infinite vertex positions in ${listNames(broken.map((mesh) => mesh.name))}`,
        expected: "finite vertex positions",
        fixHint: "Delete the corrupt vertices (Blender: Mesh > Clean Up > Delete Loose, then Merge by Distance) and re-export.",
      });
    }

    const scaled = unappliedScales(scene);
    if (scaled.length) {
      findings.push({
        // The asset still renders at the right size, so on its own this is a hygiene issue.
        severity: problem ? "error" : "warn",
        actual: `unapplied scale ${formatScale(scaled[0]!.scale)} on ${listNames(scaled.map((node) => nodeLabel(scene, node)))}`,
        expected: "node scale 1, 1, 1",
        fixHint: problem?.resetHint
          ? "Reset the scale to 1, 1, 1 (Blender: Alt+S). Do not apply it: the unscaled mesh already has a plausible size."
          : "Bake scale into the vertices (Blender: select the object, Ctrl+A > Scale) and re-export.",
      });
    }
    return findings;
  }),
};

/** Nodes whose non-unit scale reaches a drawn mesh. */
function unappliedScales(scene: SceneInfo): NodeInfo[] {
  const offenders = new Set<NodeInfo>();
  for (const node of renderNodes(scene)) {
    // Quantized meshes rely on node scale, and a skinned mesh ignores its own node transform.
    if (node.skinIndex !== undefined) continue;
    if (scene.meshes[node.meshIndex!]!.primitives.some((prim) => prim.quantized)) continue;
    for (let at: NodeInfo | undefined = node; at; at = at.parent === undefined ? undefined : scene.nodes[at.parent]) {
      if (!isUnitScale(at.scale)) offenders.add(at);
    }
  }
  return [...offenders];
}

const formatScale = (scale: readonly number[]) => scale.map((v) => round(v, 3)).join(", ");

function hasNonFinite(values: ArrayLike<number>): boolean {
  for (let i = 0; i < values.length; i++) if (!Number.isFinite(values[i]!)) return true;
  return false;
}

const pivotOrigin: Rule = {
  id: "AL003-pivot-origin",
  severity: "warn",
  description: "The pivot sits far from both the center and the base of the asset.",
  check: sceneCheck((scene) => {
    const nodes = renderNodes(scene);
    const only = nodes.length === 1 && nodes[0]!.skinIndex === undefined ? nodes[0] : undefined;
    // Engines use the scene origin as the prefab pivot and the mesh origin as the mesh pivot.
    const candidates = [scene.bounds, only && meshBounds(scene.meshes[only.meshIndex!]!.primitives)];
    for (const bounds of candidates) {
      const pivot = bounds && pivotOffset(bounds);
      if (!pivot || pivot.distance <= PIVOT_TOLERANCE * pivot.diagonal) continue;
      return [
        {
          actual: `pivot is ${round(pivot.distance)} m from the nearest of base or center (asset diagonal ${round(pivot.diagonal)} m)`,
          expected: "pivot at the base center or the bounds center",
          fixHint: `Move the geometry by (${pivot.base.map((v) => round(-v)).join(", ")}) m in glTF Y-up space to put the base center on the origin, then apply the transform (Blender: Ctrl+A > All Transforms).`,
        },
      ];
    }
    return [];
  }),
};

function pivotOffset(bounds: Bounds) {
  const size = sizeOf(bounds);
  const center = bounds.min.map((v, i) => v + size[i]! / 2);
  const base = [center[0]!, bounds.min[1], center[2]!];
  return { distance: Math.min(Math.hypot(...center), Math.hypot(...base)), diagonal: Math.hypot(...size), base };
}

const normalsWinding: Rule = {
  id: "AL004-normals-winding",
  severity: "error",
  description: "Normals are missing or invalid, or faces are inside-out.",
  check: sceneCheck((scene) => {
    const missing: string[] = [];
    const invalid: string[] = [];
    let invalidCount = 0;
    const hidden: string[] = [];
    let hiddenCount = 0;
    const flipped: string[] = [];
    let worst = 0;
    for (const mesh of renderMeshes(scene)) {
      for (const prim of mesh.primitives) {
        if (!prim.triangles) continue;
        const unlit = prim.materialIndex !== undefined && scene.materials[prim.materialIndex]?.unlit;
        if (!prim.attributes.includes("NORMAL")) {
          if (!unlit) missing.push(mesh.name);
        } else if (prim.normals) {
          const bad = countInvalidNormals(prim, prim.normals);
          if (bad.visible) invalid.push(mesh.name);
          invalidCount += bad.visible;
          if (bad.hidden) hidden.push(mesh.name);
          hiddenCount += bad.hidden;
        }
      }
      const { compared, opposed, insideOut } = analyzeWinding(mesh.primitives);
      const share = insideOut ? 1 : compared ? opposed / compared : 0;
      if (share > FLIPPED_TOLERANCE) {
        flipped.push(mesh.name);
        worst = Math.max(worst, share);
      }
    }
    const findings: RuleFinding[] = [];
    if (missing.length) {
      findings.push({
        actual: `no NORMAL attribute on ${listNames(missing)}`,
        expected: "a unit normal on every vertex",
        fixHint: "Recalculate normals (Blender: Edit Mode, select all, Shift+N) and enable Normals in the glTF export options.",
      });
    }
    if (invalid.length) {
      findings.push({
        actual: `${plural(invalidCount, "NaN or zero-length normal")} on ${listNames(invalid)}`,
        expected: "a finite, non-zero normal on every vertex",
        fixHint: "Remove degenerate faces (Blender: Mesh > Clean Up > Degenerate Dissolve), recalculate normals with Shift+N and re-export.",
      });
    }
    if (hidden.length) {
      findings.push({
        severity: "info",
        actual: `${plural(hiddenCount, "zero-length normal")} on zero-area faces of ${listNames(hidden)}`,
        expected: "no degenerate faces",
        fixHint: "No change is required, because these faces never draw. To clean them up, use Blender: Mesh > Clean Up > Degenerate Dissolve.",
      });
    }
    if (flipped.length) {
      findings.push({
        actual: `${Math.round(worst * 100)}% of faces wound inside-out on ${listNames(flipped)}`,
        expected: "counter-clockwise faces pointing outward",
        fixHint: "Flip the affected faces outward (Blender: Edit Mode, select all, Shift+N for Recalculate Outside), check with the Face Orientation overlay and re-export.",
      });
    }
    return findings;
  }),
};

/**
 * Exporters write a zero normal where a face has no area, because there is no direction to store.
 * Those are `hidden`: nothing on screen uses them. NaN and infinity are corrupt data wherever they are.
 */
function countInvalidNormals(prim: PrimitiveInfo, normals: ArrayLike<number>): { visible: number; hidden: number } {
  const count = { visible: 0, hidden: 0 };
  let onScreen: Uint8Array | undefined;
  for (let i = 0; i + 2 < normals.length; i += 3) {
    const length = Math.hypot(normals[i]!, normals[i + 1]!, normals[i + 2]!);
    if (length > 1e-6 && length < Infinity) continue;
    if (Number.isFinite(length) && prim.isTriangles && prim.positions) {
      onScreen ??= visibleVertices(prim);
      if (!onScreen[i / 3]) {
        count.hidden++;
        continue;
      }
    }
    count.visible++;
  }
  return count;
}

const missingUvs: Rule = {
  id: "AL005-missing-uvs",
  severity: "error",
  description: "A textured material is bound to a mesh without the UV set it samples.",
  check: sceneCheck((scene) => {
    const meshes: string[] = [];
    const materials: string[] = [];
    const sets = new Set<string>();
    for (const mesh of renderMeshes(scene)) {
      for (const prim of mesh.primitives) {
        const material = prim.materialIndex === undefined ? undefined : scene.materials[prim.materialIndex];
        for (const { texCoord } of material?.textures ?? []) {
          const set = `TEXCOORD_${texCoord}`;
          if (prim.attributes.includes(set)) continue;
          meshes.push(mesh.name);
          materials.push(material!.name);
          sets.add(set);
        }
      }
    }
    if (!meshes.length) return [];
    const wanted = [...sets].sort().join(", ");
    return [
      {
        actual: `${listNames(meshes)} has no ${wanted} but uses textured material ${listNames(materials)}`,
        expected: `${wanted} on every mesh with a textured material`,
        fixHint: "Unwrap the mesh (Blender: Edit Mode, U > Smart UV Project), enable UVs in the export options and re-bake textures if the layout changed.",
      },
    ];
  }),
};

export function vramBytes(texture: TextureInfo): number {
  if (!texture.width || !texture.height) return 0;
  // KTX2 stays block-compressed on the GPU (~1 byte/pixel); the rest expands to RGBA8. Mips add 1/3.
  return Math.round(texture.width * texture.height * (texture.format === "ktx2" ? 1 : 4) * (4 / 3));
}

const isPowerOfTwo = (value: number) => (value & (value - 1)) === 0;

/** A size that satisfies both the edge budget and the power-of-two check, so one resize fixes both. */
function resizeTarget(width: number, height: number, maxEdge: number): string {
  const cap = 2 ** Math.floor(Math.log2(maxEdge));
  const edge = Math.max(width, height);
  const scale = edge > maxEdge ? cap / edge : 1;
  const fit = (value: number) => Math.min(cap, 2 ** Math.max(0, Math.round(Math.log2(value * scale))));
  return `${fit(width)} x ${fit(height)} px`;
}

const textureBudget: Rule = {
  id: "AL006-texture-budget",
  severity: "error",
  description: "Textures are missing, unreadable, oversized, non-power-of-two or use too much VRAM.",
  check(asset, { budgets, linted }) {
    const findings: RuleFinding[] = [];
    const longest = asset.scene?.stats.size && Math.max(...asset.scene.stats.size);
    for (const texture of asset.textures) {
      const label = asset.kind === "texture" ? "" : `texture ${quoteName(texture.name || texture.uri || "")} `;
      if (texture.missing) {
        findings.push({
          actual: `${label}references ${quoteName(texture.uri ?? "")}: ${texture.error ?? "not found"}`,
          expected: "every image URI resolves to a local file",
          fixHint: `Restore the image at ${quoteName(texture.uri ?? "")} relative to the glTF, or re-export as .glb with textures embedded.`,
        });
        continue;
      }
      if (texture.error) {
        findings.push({
          actual: `${label}is unreadable: ${texture.error}`,
          expected: "a valid PNG, JPEG, WebP or KTX2 image",
          fixHint: "Re-export the image from its source; the file is empty, truncated or mislabelled.",
        });
        continue;
      }
      const { width, height } = texture;
      if (!width || !height) continue;
      // The same file linted on its own already reports everything that follows, bar the prop check.
      const reportedElsewhere = asset.kind === "model" && !!texture.path && linted.has(texture.path);
      const edge = Math.max(width, height);
      if (edge > budgets.maxTextureSize) {
        if (!reportedElsewhere) {
          findings.push({
            actual: `${label}${width} x ${height} px`,
            expected: `<= ${budgets.maxTextureSize} px on the longest edge`,
            fixHint: `Resize to ${resizeTarget(width, height, budgets.maxTextureSize)} or smaller.`,
          });
        }
      } else if (edge >= 4096 && longest !== undefined && longest < SMALL_PROP_METERS) {
        findings.push({
          severity: "warn",
          actual: `${label}${width} x ${height} px on a ${round(longest)} m prop`,
          expected: `<= 2048 px for props under ${SMALL_PROP_METERS} m`,
          fixHint: "Resize to 1024 or 2048 px; the extra texels are never visible at this size.",
        });
      }
      if (!reportedElsewhere && !(isPowerOfTwo(width) && isPowerOfTwo(height))) {
        findings.push({
          severity: "warn",
          actual: `${label}${width} x ${height} px is not a power of two`,
          expected: "power-of-two width and height",
          fixHint: `Resize to ${resizeTarget(width, height, budgets.maxTextureSize)} so mipmaps and GPU compression work.`,
        });
      }
    }
    const vram = asset.textures.reduce((sum, texture) => sum + vramBytes(texture), 0);
    // For a lone texture, "too large" above already says it.
    if (vram > budgets.maxTextureVramBytes && !(asset.kind === "texture" && findings.some((f) => f.severity !== "warn"))) {
      findings.push({
        actual: `~${formatBytes(vram)} of texture VRAM`,
        expected: `<= ${formatBytes(budgets.maxTextureVramBytes)}`,
        fixHint: "Halve the largest textures (each halving saves 75%), pack occlusion/roughness/metallic into one image or ship KTX2.",
      });
    }
    return findings;
  },
};

const fileSizeBudget: Rule = {
  id: "AL007-file-size-budget",
  severity: "error",
  description: "One asset, or the whole folder, exceeds the preset size cap.",
  check(asset, { budgets }) {
    const bytes = asset.totalBytes ?? asset.fileBytes;
    if (bytes === undefined || bytes <= budgets.maxFileBytes) return [];
    const external = asset.dependencies.length ? ` including ${plural(asset.dependencies.length, "external file")}` : "";
    return [
      {
        actual: `${formatBytes(bytes)}${external}`,
        expected: `<= ${formatBytes(budgets.maxFileBytes)} per asset`,
        fixHint:
          asset.kind === "texture"
            ? "Lower the resolution, or convert to WebP or KTX2."
            : "Shrink textures first (resize, WebP/KTX2), then decimate the mesh. For web delivery also run: npx @gltf-transform/cli optimize in.glb out.glb",
      },
    ];
  },
  checkFolder({ bytes, files }, { budgets }) {
    if (bytes <= budgets.maxFolderBytes) return [];
    return [
      {
        actual: `${formatBytes(bytes)} across ${plural(files, "file")}`,
        expected: `<= ${formatBytes(budgets.maxFolderBytes)} in total`,
        fixHint: "Remove unused assets, share textures between props and shrink the largest files first.",
      },
    ];
  },
};

const namingHygiene: Rule = {
  id: "AL008-naming-hygiene",
  severity: "warn",
  description: "File names contain unsafe characters, or names are exporter/AI defaults.",
  check(asset) {
    const findings: RuleFinding[] = [];
    const stem = fileStem(asset.file);
    const ext = asset.file.slice(asset.file.lastIndexOf("/") + 1 + stem.length);
    if (isDefaultName(stem) || isDefaultName(suggestName(stem))) {
      findings.push({
        actual: `default export name ${quoteName(stem + ext)}`,
        expected: "a name that describes the asset, using only letters, digits, _ and -",
        fixHint: `Rename the file after what it depicts, e.g. "WoodenCrate${ext}", and update references to it.`,
      });
    } else if (!/^[A-Za-z0-9_-]+$/.test(stem)) {
      findings.push({
        actual: `file name ${quoteName(stem + ext)}`,
        expected: "only letters, digits, _ and -",
        fixHint: `Rename the file to "${suggestName(stem)}${ext}" and update references to it.`,
      });
    }
    const scene = asset.scene;
    if (scene) {
      const names = renderNodes(scene).flatMap((node) => [node.name, scene.meshes[node.meshIndex!]!.name]);
      const defaults = names.filter(isDefaultName);
      if (defaults.length) {
        findings.push({
          actual: `default object names ${listNames(defaults)}`,
          expected: "nodes and meshes named after what they are",
          fixHint: "Rename the objects and their mesh data before exporting; engines use these names for the imported assets.",
        });
      }
    }
    return findings;
  },
};

const materialCount: Rule = {
  id: "AL009-material-count",
  severity: "warn",
  description: "Too many material slots or draw calls on one asset.",
  check: sceneCheck(({ stats }, { budgets }) => {
    const findings: RuleFinding[] = [];
    if (stats.materials !== undefined && stats.materials > budgets.maxMaterials) {
      findings.push({
        actual: plural(stats.materials, "material"),
        expected: `<= ${plural(budgets.maxMaterials, "material")}`,
        fixHint: "Bake the materials into one texture atlas and assign a single material.",
      });
    }
    if (stats.drawCalls !== undefined && stats.drawCalls > budgets.maxDrawCalls) {
      findings.push({
        actual: plural(stats.drawCalls, "draw call"),
        expected: `<= ${plural(budgets.maxDrawCalls, "draw call")}`,
        fixHint: "Join meshes that share a material (Blender: select them, Ctrl+J), or export one copy and instance it in the engine.",
      });
    }
    return findings;
  }),
};

const rigSanity: Rule = {
  id: "AL010-rig-sanity",
  severity: "warn",
  description: "Skeleton exceeds the bone budget, or skin weights are broken.",
  check: sceneCheck((scene, { budgets }) => {
    const findings: RuleFinding[] = [];
    const { bones } = scene.stats;
    if (bones !== undefined && bones > budgets.maxBones) {
      findings.push({
        actual: plural(bones, "bone"),
        expected: `<= ${plural(budgets.maxBones, "bone")}`,
        fixHint: "Remove leaf, twist and finger bones the animations do not use, transferring their weights to the parent bone.",
      });
    }
    const { vertices, meshes } = countBadWeights(scene);
    if (vertices) {
      findings.push({
        actual: `${plural(vertices, "vertex", "vertices")} on ${listNames(meshes)} with weights that do not sum to 1`,
        expected: "skin weights that sum to 1 on every vertex",
        fixHint: "Normalize the weights (Blender: Weight Paint > Weights > Normalize All, then Limit Total to 4) and re-export.",
      });
    }
    return findings;
  }),
};

function countBadWeights(scene: SceneInfo) {
  let vertices = 0;
  const meshes: string[] = [];
  const skinned = new Set(scene.nodes.filter((node) => node.skinIndex !== undefined).map((node) => node.meshIndex));
  scene.meshes.forEach((mesh, index) => {
    if (!skinned.has(index)) return;
    for (const { weights } of mesh.primitives) {
      if (!weights?.length) continue;
      let bad = 0;
      for (let v = 0; v < weights[0]!.length / 4; v++) {
        let sum = 0;
        for (const set of weights) for (let i = 0; i < 4; i++) sum += set[v * 4 + i] ?? 0;
        if (!(Math.abs(sum - 1) <= 0.02)) bad++;
      }
      vertices += bad;
      if (bad) meshes.push(mesh.name);
    }
  });
  return { vertices, meshes };
}

export const universalRules: readonly Rule[] = [
  triangleBudget,
  scaleBounds,
  pivotOrigin,
  normalsWinding,
  missingUvs,
  textureBudget,
  fileSizeBudget,
  namingHygiene,
  materialCount,
  rigSanity,
];
