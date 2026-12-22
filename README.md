# assetlint

An offline QA gate for game assets. It catches broken AI-generated and hand-made models and textures before Unity, Unreal Engine, Blender, a WebGL build or a coding agent uses them, and tells you how to fix each one.

```console
$ npx assetlint examples/broken-assets/SM_GiantBarrel.glb
SM_GiantBarrel.glb
  error  AL002-scale-bounds
         actual    60 x 90 x 60 m (longest side 90 m)
         expected  longest side between 0.02 m and 50 m
         fix       The node scale causes this: reset it to 1, 1, 1 instead of applying it, which brings the longest side to about 0.9 m, then re-export.
  ...

FAIL  2 errors, 0 warnings in 1 file (preset webgl)
```

No account, no network access, no engine install. Node 20 or later.

> v0.1 is not on npm yet. From a clone, run `npm install && npm run build`, then use `node dist/cli.js` wherever this page says `npx assetlint`.

## Command line

```sh
npx assetlint ./assets --preset webgl
npx assetlint ./Content --preset unreal-nanite --pack unreal
npx assetlint ./Assets --preset unity-mobile --pack unity --strict --format md
```

| Flag | Meaning |
| --- | --- |
| `--preset <name>` | `webgl` (default), `unity-mobile`, `unity-pc`, `unreal-nanite`, `unreal-mobile` |
| `--pack <name>` | Add the `unity` or `unreal` rules. Repeatable. Packs are never enabled by a preset alone. |
| `--format <name>` | `terminal` (default), `json`, `md` |
| `--strict` | Exit 2 when there are warnings |
| `--config <path>` | JSON config, see below |
| `--event-log <path>` | Append metadata-only NDJSON events |

| Exit code | Meaning |
| --- | --- |
| 0 | Pass (warnings allowed) |
| 1 | At least one error |
| 2 | Warnings, with `--strict` |
| 3 | Bad arguments, config or path |

Every finding has the same shape in JSON: `{ file, ruleId, severity, actual, expected, fixHint }`. Severity is `error`, `warn` or `info`; `info` never affects the result.

### Config

```json
{
  "preset": "unity-mobile",
  "packs": ["unity"],
  "strict": true,
  "budgets": { "maxTriangles": 35000, "maxSizeMeters": 200 },
  "rules": { "AL003": "off", "AL008": "error" },
  "ignore": ["**/raw/**", "*_WIP.glb"]
}
```

`budgets` overrides the preset; the available keys are in [`src/presets/webgl.json`](src/presets/webgl.json). Command-line flags win over the config.

## What it reads

| Format | Notes |
| --- | --- |
| `.glb`, `.gltf` | Draco and meshopt geometry is not decompressed: budgets, size, UVs and materials are still checked, and a note says which checks were partial. |
| `.png`, `.jpg`, `.webp`, `.ktx2` | Dimensions and file size, standalone or embedded. |

Other asset formats in a folder (`.fbx`, `.obj`, `.blend`, `.usd`, ...) are listed as **not checked**. Export them as `.glb` to lint them.

## Rules

### Universal

| Rule | Severity | Catches |
| --- | --- | --- |
| `AL001-triangle-budget` | error | More triangles drawn than the preset allows, instances included |
| `AL002-scale-bounds` | error | 100x unit mismatches, unapplied node scale, NaN positions |
| `AL003-pivot-origin` | warn | Pivot far from both base and center |
| `AL004-normals-winding` | error | Missing, NaN or zero normals; inside-out faces |
| `AL005-missing-uvs` | error | Textured material without the UV set it samples |
| `AL006-texture-budget` | error / warn | Missing, unreadable or oversized textures, VRAM; non-power-of-two and 4K on small props are warnings |
| `AL007-file-size-budget` | error | One asset, or the whole folder, over the size cap |
| `AL008-naming-hygiene` | warn | Unsafe characters, default names such as `mesh_0` or `tripo_output` |
| `AL009-material-count` | warn | Too many materials or draw calls |
| `AL010-rig-sanity` | warn | Too many bones, weights that do not sum to 1 |

`AL000-asset-load` is reported when a file cannot be read at all. It cannot be turned off.

### `--pack unreal` (UE 5.5+)

| Rule | Severity | Catches |
| --- | --- | --- |
| `UE001-nanite-material-compat` | error | Translucent materials on Nanite targets (`unreal-nanite` only) |
| `UE002-material-slot-stability` | error / warn | Unnamed, duplicate or auto-numbered material slots |
| `UE003-collision-prefixes` | error / warn | `UCX_`/`UBX_`/`USP_`/`UCP_` hulls that match no mesh, are misspelled, or carry materials |
| `UE004-naming-prefixes` | warn | Missing `SM_`, `SK_`, `T_..._D/_N/_ORM`, `M_`/`MI_`; unsafe folder names |
| `UE005-normal-green-channel` | warn / info | OpenGL normal maps heading for Unreal's DirectX convention |
| `UE006-lightmap-uvs` | warn | No second UV set on static meshes (non-Nanite presets) |

`UE005` goes by names (`_nor_gl`, `NormalDX`) and by the glTF specification. It does not analyse pixels, so an unlabelled OpenGL texture is not detected.

### `--pack unity`

| Rule | Severity | Catches |
| --- | --- | --- |
| `UN001-meter-scale-yup` | error / warn | Unit mismatches; roots with offset, rotation (Z-up leftovers) or scale |
| `UN002-webgl-bundle-budget` | error / warn | Over 2 MB per asset or 15 MB per folder; textures Unity cannot compress (`webgl` preset only) |
| `UN003-prefab-mesh-hygiene` | warn | Unmerged multi-mesh exports, default node names |

## SDK

```ts
import { createAssetGuard } from "assetlint";

const guard = createAssetGuard({ mode: "enforce", preset: "unity-mobile", packs: ["unity"] });

// Boot: throws AssetGuardError in enforce mode if the asset is rejected.
await guard.registerAsset("assets/Crate.glb");

// Runtime: never throws for a bad asset. Hand fixHints back to the agent.
const result = await guard.beforeImport({ file: "assets/Lamp.glb", targetEngine: "unreal" });
if (!result.allowed) return { error: result.message, fixHints: result.fixHints };

await guard.beforeBuild({ dir: "assets", preset: "webgl" });
```

| Mode | Bad asset |
| --- | --- |
| `observe` | Returned in the result only |
| `warn` (default) | Also logged through `logger.warn` |
| `enforce` | `allowed: false`, and `registerAsset` throws |

`targetEngine` turns on that engine's pack, and switches to `unity-pc` or `unreal-nanite` if the configured preset belongs to another engine.

`registerAsset` also takes metadata when there is no file yet, for example `{ name: "Crate.glb", triangles: 180000 }`. The result then has `verified: "metadata"`, because geometry was not checked.

`lintPath`, `formatReport`, `exitCodeFor` and the types for custom rules and loaders are exported too.

## MCP server

`assetlint mcp` runs a local stdio server that sits next to your engine's own MCP server. It is read-only and proxies nothing.

```sh
claude mcp add assetlint -- npx assetlint mcp
```

```json
{ "mcpServers": { "assetlint": { "command": "npx", "args": ["assetlint", "mcp"] } } }
```

From a clone, use `node /absolute/path/to/assetlint/dist/cli.js mcp` as the command.

Tools: `assetlint_check_file`, `assetlint_check_dir` (at most 100 findings, errors first) and `assetlint_list_presets`.

## Event log

Off by default. `--event-log <path>` (CLI and `mcp`) or `eventLog` (SDK) appends one line per asset:

```json
{"ts":"2026-01-01T12:00:00.000Z","provider":"local","agent":"assetlint","engine":"unreal","event":"cli.check","file":"SM_Crate.glb","preset":"unreal-nanite","status":"fail","failedRules":["AL005-missing-uvs"],"fileBytes":1772}
```

Those ten fields are the whole schema, and anything else is rejected. Paths are relative to the linted folder. The CLI and MCP server read `provider` and `agent` from `ASSETLINT_PROVIDER` and `ASSETLINT_AGENT`; the MCP server otherwise uses the client's own name.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). MIT licensed.
