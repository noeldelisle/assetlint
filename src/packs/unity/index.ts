import { isUnitScale, nodeLabel, renderNodes } from "../../core/geometry.js";
import { isDefaultName } from "../../core/naming.js";
import { formatBytes, listNames, quoteName, round } from "../../core/text.js";
import type { SceneInfo } from "../../core/types.js";
import { sceneCheck, type Rule, type RuleFinding } from "../../rules/types.js";
import { formatSize, sizeProblem } from "../../rules/universal.js";

const MB = 1024 ** 2;
/** Tighter than the `webgl` preset: Unity's own runtime already costs several MB of download. */
const WEBGL_ASSET_BYTES = 2 * MB;
const WEBGL_FOLDER_BYTES = 15 * MB;
const MAX_MESH_OBJECTS = 8;

const meterScale: Rule = {
  id: "UN001-meter-scale-yup",
  pack: "unity",
  severity: "error",
  description: "Asset is not in meters and Y-up, or its root transform is not clean.",
  check: sceneCheck((scene, { budgets }) => {
    const findings: RuleFinding[] = [];
    const problem = sizeProblem(scene, budgets);
    if (problem?.factor) {
      findings.push({
        actual: `${formatSize(problem.size)} in Unity units`,
        expected: "1 unit = 1 meter",
        // No Scale Factor stopgap next to a reset: doing both would correct the size twice.
        fixHint:
          problem.resetHint ??
          `Re-export in meters (scale by ${problem.factor}). As a stopgap, set the model importer's Scale Factor to ${problem.factor}.`,
      });
    }
    const dirty: { name: string; problems: string; zUp: boolean }[] = [];
    scene.nodes.forEach((node, index) => {
      if (node.parent !== undefined || !hasGeometry(scene, index)) return;
      const zUp = isQuarterTurnAboutX(node.rotation);
      const problems = [
        Math.hypot(...node.translation) > 1e-3 && `position (${node.translation.map((v) => round(v, 3)).join(", ")})`,
        Math.abs(node.rotation[3]) < 0.9999 && (zUp ? "a 90 degree X rotation (Z-up leftover)" : "a rotation"),
        !isUnitScale(node.scale) && !isQuantized(scene, node.meshIndex) && `scale (${node.scale.map((v) => round(v, 3)).join(", ")})`,
      ].filter(Boolean);
      if (problems.length) dirty.push({ name: nodeLabel(scene, node), problems: problems.join(", "), zUp });
    });
    if (dirty.length) {
      const zUp = dirty.some((root) => root.zUp);
      const others = dirty.length > 1 ? ` (and ${dirty.length - 1} more unclean root${dirty.length > 2 ? "s" : ""})` : "";
      // A unit mistake in the scale has to be corrected first, or applying it makes it permanent.
      const first = problem?.resetHint
        ? "Reset the node scale to 1, 1, 1 first (Blender: Alt+S) and do not apply it. Then apply"
        : problem?.factor
          ? "Correct the size first, then apply"
          : "Apply";
      const which = problem?.resetHint ? "any remaining transforms" : "all transforms";
      findings.push({
        severity: "warn",
        actual: `root ${quoteName(dirty[0]!.name)} has ${dirty[0]!.problems}${others}`,
        expected: "root position 0, rotation 0, scale 1, Y-up",
        fixHint: `${first} ${which} before export (Blender: Ctrl+A > All Transforms)${zUp ? " and enable +Y Up in the glTF exporter" : ""}, so the prefab root is clean.`,
      });
    }
    return findings;
  }),
};

function hasGeometry(scene: SceneInfo, index: number, seen = new Set<number>()): boolean {
  if (seen.has(index)) return false;
  seen.add(index);
  const node = scene.nodes[index]!;
  // A skinned mesh is placed by its joints, so its own transform does not matter.
  if (node.meshIndex !== undefined && node.skinIndex === undefined) return true;
  return node.children.some((child) => hasGeometry(scene, child, seen));
}

function isQuantized(scene: SceneInfo, meshIndex: number | undefined): boolean {
  return meshIndex !== undefined && scene.meshes[meshIndex]!.primitives.some((prim) => prim.quantized);
}

function isQuarterTurnAboutX([x, y, z, w]: readonly number[]): boolean {
  const close = (a: number, b: number) => Math.abs(a - b) < 1e-2;
  return close(Math.abs(x!), Math.SQRT1_2) && close(Math.abs(w!), Math.SQRT1_2) && close(y!, 0) && close(z!, 0);
}

const webglBundle: Rule = {
  id: "UN002-webgl-bundle-budget",
  pack: "unity",
  severity: "error",
  description: "Asset or folder too heavy for a Unity WebGL build, or textures cannot be GPU-compressed.",
  check(asset, { preset, linted }) {
    if (preset.engine !== "webgl") return [];
    const findings: RuleFinding[] = [];
    const bytes = asset.totalBytes ?? asset.fileBytes;
    if (bytes !== undefined && bytes > WEBGL_ASSET_BYTES) {
      findings.push({
        actual: formatBytes(bytes),
        expected: `<= ${formatBytes(WEBGL_ASSET_BYTES)} per asset in a Unity WebGL build`,
        fixHint: "Shrink textures and decimate the mesh, or load the asset on demand through Addressables instead of the initial build.",
      });
    }
    for (const { name, uri, path, width, height } of asset.textures) {
      if (!width || !height || (width % 4 === 0 && height % 4 === 0)) continue;
      if (asset.kind === "model" && path && linted.has(path)) continue;
      const snap = (value: number) => Math.max(4, Math.round(value / 4) * 4);
      findings.push({
        severity: "warn",
        actual: `texture ${quoteName(name || uri || "")} is ${width} x ${height} px`,
        expected: "width and height divisible by 4",
        fixHint: `Resize to ${snap(width)} x ${snap(height)} px or a power of two; Unity cannot DXT/ETC2-compress it otherwise and ships it uncompressed.`,
      });
    }
    return findings;
  },
  checkFolder({ bytes }, { preset }) {
    if (preset.engine !== "webgl" || bytes <= WEBGL_FOLDER_BYTES) return [];
    return [
      {
        actual: `${formatBytes(bytes)} of assets`,
        expected: `<= ${formatBytes(WEBGL_FOLDER_BYTES)} in a Unity WebGL build`,
        fixHint: "Move non-essential assets to Addressables or AssetBundles and shrink the largest textures.",
      },
    ];
  },
};

const prefabHygiene: Rule = {
  id: "UN003-prefab-mesh-hygiene",
  pack: "unity",
  severity: "warn",
  description: "Unmerged multi-mesh exports and default node names that make messy prefabs.",
  check: sceneCheck((scene) => {
    const findings: RuleFinding[] = [];
    const nodes = renderNodes(scene);
    const unnamed = nodes.filter((node) => isDefaultName(nodeLabel(scene, node)));
    // Several parts are fine when an artist named them; a pile of default names is an AI export.
    if (!scene.stats.skinned && (nodes.length > MAX_MESH_OBJECTS || (nodes.length > 1 && unnamed.length > 1))) {
      findings.push({
        actual: `${nodes.length} separate mesh objects`,
        expected: `one merged mesh, or at most ${MAX_MESH_OBJECTS} deliberately named parts`,
        fixHint: "Join the parts into one mesh (Blender: select all, Ctrl+J), keeping only parts that move independently.",
      });
    }
    const defaults = scene.nodes
      .filter((node) => node.parent === undefined || node.meshIndex !== undefined)
      .map((node) => nodeLabel(scene, node))
      .filter(isDefaultName);
    if (defaults.length) {
      findings.push({
        actual: `default node names ${listNames(defaults)}`,
        expected: "descriptive GameObject names",
        fixHint: "Rename the objects before export; Unity uses them for the prefab hierarchy and matches them on re-import.",
      });
    }
    return findings;
  }),
};

export const unityRules: readonly Rule[] = [meterScale, webglBundle, prefabHygiene];
