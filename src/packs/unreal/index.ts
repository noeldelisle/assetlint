import { COLLISION_PREFIX, isCollisionNode, renderMeshes, renderNodes, usedMaterialIndices } from "../../core/geometry.js";
import { isDefaultName, isUnstableMaterialName, suggestName } from "../../core/naming.js";
import { fileStem, listNames, quoteName } from "../../core/text.js";
import type { SceneInfo } from "../../core/types.js";
import { sceneCheck, type Rule, type RuleFinding } from "../../rules/types.js";

const naniteMaterials: Rule = {
  id: "UE001-nanite-material-compat",
  pack: "unreal",
  severity: "error",
  description: "Translucent materials on Nanite-targeted meshes (Nanite supports only Opaque and Masked).",
  check: sceneCheck((scene, { preset }) => {
    if (!preset.nanite) return [];
    const translucent = usedMaterialIndices(scene)
      .map((index) => scene.materials[index]!)
      .filter((material) => material.alphaMode === "BLEND" || material.transmissive);
    if (!translucent.length) return [];
    return [
      {
        actual: `translucent material ${listNames(translucent.map((material) => material.name))}`,
        expected: "Opaque or Masked materials on Nanite meshes",
        fixHint: "Set alphaMode to OPAQUE, or MASK for cut-outs such as foliage. For real glass, split those faces into a separate mesh and disable Nanite on it.",
      },
    ];
  }),
};

const slotStability: Rule = {
  id: "UE002-material-slot-stability",
  pack: "unreal",
  severity: "error",
  description: "Material slots are unnamed, duplicated, or named so that re-imports shuffle them.",
  check: sceneCheck((scene) => {
    const findings: RuleFinding[] = [];
    const used = usedMaterialIndices(scene).map((index) => scene.materials[index]!.name);
    const unnamed = used.filter((name) => !name.trim()).length;
    const unassigned = renderMeshes(scene).filter((mesh) =>
      mesh.primitives.some((prim) => prim.triangles && prim.materialIndex === undefined),
    );
    if (unnamed || unassigned.length) {
      findings.push({
        actual: [
          unnamed && `${unnamed} unnamed material slot${unnamed === 1 ? "" : "s"}`,
          unassigned.length && `no material assigned on ${listNames(unassigned.map((mesh) => mesh.name))}`,
        ]
          .filter(Boolean)
          .join("; "),
        expected: "a named material on every slot",
        fixHint: "Assign a material to every face and name it, e.g. M_Crate_Wood. Interchange keeps source slot order and matches slots by name on re-import.",
      });
    }
    const duplicates = used.filter((name, index) => name.trim() && used.indexOf(name) !== index);
    if (duplicates.length) {
      findings.push({
        actual: `duplicate material name ${listNames(duplicates)}`,
        expected: "a unique name per material",
        fixHint: "Merge the duplicates if they are the same material, otherwise rename them so each slot is unique.",
      });
    }
    const split = renderMeshes(scene).filter((mesh) => {
      const slots = mesh.primitives.flatMap((prim) => prim.materialIndex ?? []);
      return new Set(slots).size !== slots.length;
    });
    if (split.length) {
      findings.push({
        severity: "warn",
        actual: `the same material fills several slots on ${listNames(split.map((mesh) => mesh.name))}`,
        expected: "one slot per material on each mesh",
        fixHint: "Join the faces that share a material into one primitive (Blender: remove the duplicate slots, then re-export).",
      });
    }
    const unstable = used.filter((name) => name.trim() && isUnstableMaterialName(name));
    if (unstable.length) {
      findings.push({
        severity: "warn",
        actual: `auto-generated material name ${listNames(unstable)}`,
        expected: "stable, descriptive material names",
        fixHint: "Rename to something descriptive such as M_Crate_Wood; numbered defaults change between exports and reassign slots.",
      });
    }
    return findings;
  }),
};

/** Splits `UCX_Rock_01` into candidates `Rock_01` and `Rock`: the trailing index is optional. */
function collisionTargets(name: string): string[] {
  const base = name.replace(COLLISION_PREFIX, "");
  return [base, base.replace(/_\d+$/, "")];
}

/** Prefixes that were meant to be Unreal's but will be imported as visible geometry. */
function repairCollisionName(name: string, targets: Set<string>): string | undefined {
  const match = /^(ucx|ubx|usp|ucp)[_\-. ]*(.+)$/i.exec(name);
  if (!match || COLLISION_PREFIX.test(name)) return undefined;
  const repaired = `${match[1]!.toUpperCase()}_${match[2]}`;
  // Require separation or a real target, so names like "USPistol" are left alone.
  const deliberate = /^(ucx|ubx|ucp)[_\-. ]/i.test(name);
  return deliberate || collisionTargets(repaired).some((target) => targets.has(target)) ? repaired : undefined;
}

const collisionPrefixes: Rule = {
  id: "UE003-collision-prefixes",
  pack: "unreal",
  severity: "error",
  description: "UCX_/UBX_/USP_/UCP_ collision nodes that Unreal will not match to a render mesh.",
  check: sceneCheck((scene) => {
    const findings: RuleFinding[] = [];
    const targets = new Set(
      renderNodes(scene).flatMap((node) => [node.name, scene.meshes[node.meshIndex!]!.name]).filter(Boolean),
    );
    const example = [...targets].find((name) => !repairCollisionName(name, targets)) ?? "SM_MyMesh";

    const malformed: { name: string; repaired: string }[] = [];
    const orphans: string[] = [];
    const withMaterial: string[] = [];
    for (const node of scene.nodes) {
      if (node.meshIndex === undefined) continue;
      const mesh = scene.meshes[node.meshIndex]!;
      if (!isCollisionNode(scene, node)) {
        const repaired = repairCollisionName(node.name, targets);
        if (repaired) malformed.push({ name: node.name, repaired });
        continue;
      }
      const name = COLLISION_PREFIX.test(node.name) ? node.name : mesh.name;
      if (!collisionTargets(name).some((target) => targets.has(target))) orphans.push(name);
      if (mesh.primitives.some((prim) => prim.materialIndex !== undefined)) withMaterial.push(name);
    }
    if (malformed.length) {
      findings.push({
        actual: `malformed collision name ${listNames(malformed.map(({ name }) => name))}`,
        expected: "UCX_, UBX_, USP_ or UCP_ (upper case, underscore)",
        fixHint: `Rename ${quoteName(malformed[0]!.name)} to ${quoteName(malformed[0]!.repaired)}${malformed.length > 1 ? " and the others the same way" : ""}; otherwise Unreal imports it as visible geometry.`,
      });
    }
    if (orphans.length) {
      const prefix = orphans[0]!.slice(0, 4);
      findings.push({
        actual: `${listNames(orphans)} matches no render mesh`,
        expected: `${prefix}<RenderMeshName> or ${prefix}<RenderMeshName>_01`,
        fixHint: `Rename to "${prefix}${suggestName(example)}_01"${orphans.length > 1 ? ", _02 and so on" : ""}, matching the render mesh name exactly.`,
      });
    }
    if (withMaterial.length) {
      findings.push({
        severity: "warn",
        actual: `collision mesh ${listNames(withMaterial)} has a render material`,
        expected: "no material on collision geometry",
        fixHint: "Remove all material slots from the collision mesh so it does not add a slot to the imported asset.",
      });
    }
    return findings;
  }),
};

/** `_D`, `_N` and `_ORM` first; the rest are common in Epic's own content. */
const TEXTURE_SUFFIXES = ["D", "N", "ORM", "BC", "E", "M", "R", "AO", "H", "A"];
const NORMAL_WORD = "(?:n|nor|norm|nrm|normals?|normalmap)";

const namingPrefixes: Rule = {
  id: "UE004-naming-prefixes",
  pack: "unreal",
  severity: "warn",
  description: "Assets, textures and materials do not follow Unreal naming prefixes, or paths are not content-safe.",
  check(asset) {
    const findings: RuleFinding[] = [];
    const stem = fileStem(asset.file);
    if (asset.kind === "texture") {
      const suffix = new RegExp(`_(${TEXTURE_SUFFIXES.join("|")})$`);
      if (!stem.startsWith("T_") || !suffix.test(stem)) {
        const base = suggestName(stem).replace(/^t_/i, "");
        const example = guessTextureName(base);
        findings.push({
          actual: `texture name ${quoteName(stem)}`,
          expected: "T_<Name>_D, T_<Name>_N or T_<Name>_ORM",
          fixHint: `Rename to "${example}" (_D base color, _N normal, _ORM packed occlusion/roughness/metallic).`,
        });
      }
    } else {
      const prefix = asset.scene?.stats.skinned ? "SK_" : "SM_";
      if (!stem.startsWith(prefix)) {
        const clean = suggestName(stem).replace(/^(sm|sk)_/i, "");
        const base = isDefaultName(clean) ? "WoodenCrate" : clean;
        findings.push({
          actual: `mesh file name ${quoteName(stem)}`,
          expected: `${prefix}<Name> for ${prefix === "SK_" ? "skeletal" : "static"} meshes`,
          fixHint: `Rename to ${isDefaultName(clean) ? "something descriptive such as " : ""}"${prefix}${base}".`,
        });
      }
    }
    const folders = asset.file.split("/").slice(0, -1);
    const unsafe = folders.filter((folder) => folder !== ".." && !/^[A-Za-z0-9_]+$/.test(folder));
    if (unsafe.length) {
      findings.push({
        actual: `content folder ${listNames(unsafe)}`,
        expected: "folders with only letters, digits and _",
        fixHint: `Rename to ${listNames(unsafe.map((folder) => suggestName(folder).replace(/-/g, "_")))}; Unreal package paths reject or mangle other characters.`,
      });
    }
    return asset.scene ? [...findings, ...materialPrefixes(asset.scene)] : findings;
  },
};

function materialPrefixes(scene: SceneInfo): RuleFinding[] {
  const names = usedMaterialIndices(scene)
    .map((index) => scene.materials[index]!.name)
    // Unnamed and default names already fail UE002.
    .filter((name) => name.trim() && !isUnstableMaterialName(name) && !/^MI?_/.test(name));
  if (!names.length) return [];
  return [
    {
      actual: `material ${listNames(names)}`,
      expected: "M_<Name> for materials, MI_<Name> for instances",
      fixHint: `Rename to ${listNames(names.map((name) => `M_${suggestName(name)}`))}.`,
    },
  ];
}

function guessTextureName(base: string): string {
  const match = new RegExp(`^(.*?)_?(${NORMAL_WORD}(?:_?(?:gl|dx|ogl|opengl|directx))?)$`, "i").exec(base);
  if (match?.[1]) return `T_${match[1]}_N`;
  return `T_${base.replace(/_?(basecolor|base_color|albedo|diffuse|diff|color|col)$/i, "") || base}_D`;
}

const OPENGL_NAME = new RegExp(`(^|[_\\-. ])${NORMAL_WORD}[_\\-. ]?(gl|ogl|opengl)([_\\-. ]|$)|normal(gl|ogl|opengl)`, "i");
const DIRECTX_NAME = new RegExp(`(^|[_\\-. ])${NORMAL_WORD}[_\\-. ]?(dx|directx|d3d)([_\\-. ]|$)|normal(dx|directx)`, "i");

const normalGreenChannel: Rule = {
  id: "UE005-normal-green-channel",
  pack: "unreal",
  severity: "warn",
  description: "OpenGL (+Y) normal maps heading into Unreal, which expects DirectX (-Y).",
  check(asset) {
    if (asset.kind === "texture") {
      if (!OPENGL_NAME.test(fileStem(asset.file))) return [];
      return [
        {
          actual: "normal map named as OpenGL (+Y)",
          expected: "DirectX (-Y) green channel",
          fixHint: "Invert the green channel before import, or enable Flip Green Channel on the texture asset in Unreal. Then rename it with the _N suffix.",
        },
      ];
    }
    const normalMaps = new Set(
      (asset.scene?.materials ?? []).flatMap((material) =>
        material.textures.filter(({ slot }) => /normalTexture$/i.test(slot)).flatMap(({ textureIndex }) => textureIndex ?? []),
      ),
    );
    const names = [...normalMaps].flatMap((index) => asset.textures[index]?.name || asset.textures[index]?.uri || "normal map");
    if (!names.length) return [];
    const directx = names.filter((name) => DIRECTX_NAME.test(fileStem(name)));
    if (directx.length) {
      return [
        {
          actual: `glTF normal map ${listNames(directx)} is named as DirectX (-Y)`,
          expected: "OpenGL (+Y) normal maps inside glTF, as its specification requires",
          fixHint: "Invert the green channel of the source image and re-export, so importers that convert glTF normals do not flip it twice.",
        },
      ];
    }
    // Every valid glTF has +Y normals, so this is a reminder rather than a defect.
    return [
      {
        severity: "info",
        actual: `glTF normal map ${listNames(names)} is OpenGL (+Y) by specification`,
        expected: "DirectX (-Y) once inside Unreal",
        fixHint: "After import, check that bumps are lit from the correct side; if they look inverted, toggle Flip Green Channel on the texture asset.",
      },
    ];
  },
};

const lightmapUvs: Rule = {
  id: "UE006-lightmap-uvs",
  pack: "unreal",
  severity: "warn",
  description: "Static meshes without a second UV set for baked lighting (non-Nanite targets).",
  check: sceneCheck((scene, { preset }) => {
    if (preset.nanite || scene.stats.skinned) return [];
    const missing = renderMeshes(scene).filter((mesh) =>
      mesh.primitives.some((prim) => prim.triangles && !prim.attributes.includes("TEXCOORD_1")),
    );
    if (!missing.length) return [];
    return [
      {
        actual: `no TEXCOORD_1 on ${listNames(missing.map((mesh) => mesh.name))}`,
        expected: "a second, non-overlapping UV set for lightmaps",
        fixHint: "Add a second UV map (Blender: Object Data > UV Maps > +, then U > Lightmap Pack) and export it, or enable Generate Lightmap UVs in the Unreal import settings.",
      },
    ];
  }),
};

export const unrealRules: readonly Rule[] = [
  naniteMaterials,
  slotStability,
  collisionPrefixes,
  namingPrefixes,
  normalGreenChannel,
  lightmapUvs,
];
