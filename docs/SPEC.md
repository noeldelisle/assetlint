# `assetlint` — Full Development Spec (Unity + Unreal Engine + Blender + glTF)

## 1. Project Vision
`assetlint` is a headless, zero-auth, offline-first open-source QA gate for AI-generated and indie game assets across **Unity, Unreal Engine 5 (5.5+ via Interchange), Blender, and glTF/WebGL**. It catches broken AI-generated 3D/2D assets (flipped normals, 100x scale mismatches, 180k-tri props, missing textures/UVs, translucent materials breaking Nanite, shuffled material slots, invalid `UCX_`/`UBX_` collision prefixes, DirectX vs OpenGL normal-map green-channel mismatches, missing lightmap UVs, and bloated WebGL bundles) before engines or coding agents build with them — returning deterministic pass/fail reports with machine-actionable `fixHint` instructions.

## 2. Architecture: Dual-Mode Core + v0.2 Sibling MCP & Metadata Event Stream
Build one cleanly decoupled TypeScript core (`assetlint`) on **Node 20+** exporting:
1. **Mode 1 — Standalone CLI (`npx assetlint <dir-or-file>`):**
   - Flags: `--preset webgl|unity-mobile|unity-pc|unreal-nanite|unreal-mobile`, `--pack unity|unreal`, `--format terminal|json|md`, `--strict`, `--config <path>`, `--event-log <path>`.
   - Exit codes: `0` pass, `1` errors, `2` warnings (in `--strict`).
   - Every finding outputs `{ file, ruleId, severity, actual, expected, fixHint }`.
2. **Mode 2 — Embeddable Harness SDK (`import { createAssetGuard } from "assetlint"`):**
   - Boot / registration gate: `guard.registerAsset(pathOrMeta)` (`mode: "observe" | "warn" | "enforce"`).
   - Runtime middleware: `guard.beforeImport({ file, targetEngine })` and `guard.beforeBuild({ dir, preset })` returning structured pass/fail + `fixHint` payloads straight back to calling agent loops.
3. **v0.2 Sibling Local MCP Server & Metadata-Only NDJSON Event Stream (include clean working scaffolding/implementation):**
   - `assetlint mcp` — tiny local stdio sibling MCP server exposing `assetlint_check_file`, `assetlint_check_dir`, and `assetlint_list_presets` (zero proxying, sits alongside existing MCPs in Claude Code, Codex, Grok Bot, and Muse Code).
   - Optional metadata-only NDJSON event writer (`assetlint-events.jsonl`): `{ ts, provider, agent, engine, event, file, preset, status, failedRules, fileBytes }` — never logs binaries, raw prompts, or secrets.

## 3. v0.1 Loaders & Presets
- **Loaders (v0.1):**
  - `.glb` / `.gltf` inspector using `@gltf-transform/core` (natively imported by Unity, Unreal Engine 5.5+ Interchange, Blender, Godot, and WebGL).
  - Texture inspector (`.png`, `.jpg`, `.webp`, `.ktx2`) using `image-size` + file stats.
  - Clean `AssetLoader` interface ready for v0.2 community PRs (`.fbx`, `.udatasmith`, `.obj`, `.usd`, audio, optional UE Editor Python `.uasset` exporter).
- **5 Built-in Presets (`src/presets/*.json`):** `webgl`, `unity-mobile`, `unity-pc`, `unreal-nanite`, `unreal-mobile`.

## 4. Core Checks List (Universal + Unreal Pack + Unity Pack)
### Universal Rules (`AL001`–`AL010`):
- `AL001-triangle-budget` (Error): Mesh triangles exceed preset budget (relaxed for `unreal-nanite`, strict for `webgl`/`unity-mobile`/`unreal-mobile`).
- `AL002-scale-bounds` (Error): Bounding box outside expected unit range (100x m/cm mismatch) or unapplied non-unit node scale.
- `AL003-pivot-origin` (Warn): Mesh pivot/origin floating far from base or center bounds.
- `AL004-normals-winding` (Error): Missing, NaN, zero-length normals, or inverted face winding (inside-out faces).
- `AL005-missing-uvs` (Error): Textured material bound to mesh lacking `TEXCOORD_0`.
- `AL006-texture-budget` (Warn/Error): Non-power-of-two textures, oversized textures (4K on small props), missing external image URIs, or excessive VRAM.
- `AL007-file-size-budget` (Error): Single file or total folder exceeds preset bundle cap (critical for WebGL).
- `AL008-naming-hygiene` (Warn): Spaces/special chars in filenames or default AI export names (`mesh_0`, `Scene`, `tripo_output`).
- `AL009-material-count` (Warn): Excessive material slots / draw calls on one prop.
- `AL010-rig-sanity` (Warn): Skinned mesh exceeding preset bone count or unnormalized skin weights.

### First-Class Unreal Engine Rule Pack (`--pack unreal`):
- `UE001-nanite-material-compat`: Flags translucent/alpha-blended materials on Nanite-targeted meshes (UE5 Nanite only supports Opaque and Masked).
- `UE002-material-slot-stability`: Flags unnamed, duplicate, or unstable material slots (UE5 Interchange strictly preserves source slot order).
- `UE003-collision-prefixes`: Validates UE Interchange collision nodes (`UCX_`, `UBX_`, `USP_`, `UCP_` matching base mesh name, stripped of render materials).
- `UE004-naming-prefixes`: Validates UE prefixes (`SM_`, `SK_`, `T_` + `_D`/`_N`/`_ORM`, `M_`/`MI_`) and clean content paths.
- `UE005-normal-green-channel`: Warns on OpenGL (`+Y`) vs Unreal DirectX (`-Y`) normal-map convention mismatch.
- `UE006-lightmap-uvs`: Flags non-Nanite / `unreal-mobile` static meshes missing `TEXCOORD_1` lightmap UVs.

### First-Class Unity Rule Pack (`--pack unity`):
- `UN001-meter-scale-yup`: Validates meter-scale Y-up bounds and clean root transforms.
- `UN002-webgl-bundle-budget`: Strict WebGL per-asset + folder size and texture compression readiness.
- `UN003-prefab-mesh-hygiene`: Flags unmerged multi-mesh AI exports and default Blender/Tripo node names.

## 5. Tech Stack & Repo Structure
- **TypeScript on Node 20+**, `@gltf-transform/core`, `image-size`, `commander`, `zod`, `picocolors`, `vitest`, `tsup`, MIT license.
- Clean decoupled structure: `src/index.ts`, `src/cli.ts`, `src/core/`, `src/sdk/asset-guard.ts`, `src/mcp/server.ts`, `src/loaders/`, `src/presets/`, `src/packs/unity/`, `src/packs/unreal/`, `src/rules/`, `src/reporters/`, `examples/broken-assets/` (tiny synthetic `.glb` + texture fixtures `< 50 KB` total, programmatically generated in tests/scripts), `tests/`, `docs/`, `CONTRIBUTING.md`, `README.md`.

## 6. Deliverable & Quality Bar
- `npm run build` and `npm test` pass completely.
- Running `node dist/cli.js examples/broken-assets --preset webgl` and `--preset unreal-nanite --pack unreal` produces crisp terminal, JSON (with `fixHint`), and Markdown reports.
- `createAssetGuard` SDK tested in `observe`, `warn`, and `enforce` modes; sibling MCP server tools + NDJSON event log tested.
- `CONTRIBUTING.md` documents Tier 1/2/3 PRs (engine presets, rule packs, loaders) and the `< 50 KB` synthetic fixture rule.
- Local-only build on branch `feat/v0.1-mvp`; do not push to GitHub or publish to npm.
