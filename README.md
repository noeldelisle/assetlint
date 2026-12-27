# assetlint

[![CI](https://github.com/noeldelisle/assetlint/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/noeldelisle/assetlint/actions/workflows/ci.yml)

An offline QA gate for game assets. It catches broken AI-generated and hand-made models and textures before Unity, Unreal Engine, Blender, a WebGL build or a coding agent uses them, and tells you how to fix each one.

```console
$ npx assetlint ./examples/broken-game
characters/Goblin.glb
  warn   AL010-rig-sanity
         actual    24 vertices on "Goblin" with weights that do not sum to 1
         expected  skin weights that sum to 1 on every vertex
         fix       Normalize the weights (Blender: Weight Paint > Weights > Normalize All, then Limit Total to 4) and re-export.

props/Barrel.glb
  error  AL002-scale-bounds
         actual    60 x 90 x 60 m (longest side 90 m)
         expected  longest side between 0.02 m and 50 m
         fix       The node scale causes this: reset it to 1, 1, 1 instead of applying it, which brings the longest side to about 0.9 m, then re-export.
  error  AL002-scale-bounds
         actual    unapplied scale 100, 100, 100 on "Barrel"
         expected  node scale 1, 1, 1
         fix       Reset the scale to 1, 1, 1 (Blender: Alt+S). Do not apply it: the unscaled mesh already has a plausible size.

props/Bucket.glb
  error  AL004-normals-winding
         actual    100% of faces wound inside-out on "Bucket"
         expected  counter-clockwise faces pointing outward
         fix       Flip the affected faces outward (Blender: Edit Mode, select all, Shift+N for Recalculate Outside), check with the Face Orientation overlay and re-export.

props/Mailbox.gltf
  error  AL006-texture-budget
         actual    texture "Mailbox.png" references "../textures/Mailbox.png": file not found
         expected  every image URI resolves to a local file
         fix       Restore the image at "../textures/Mailbox.png" relative to the glTF, or re-export as .glb with textures embedded.

props/Signpost.glb
  error  AL005-missing-uvs
         actual    "Signpost" has no TEXCOORD_0 but uses textured material "SignPaint"
         expected  TEXCOORD_0 on every mesh with a textured material
         fix       Unwrap the mesh (Blender: Edit Mode, U > Smart UV Project), enable UVs in the export options and re-bake textures if the layout changed.

props/tripo_output (1).glb
  warn   AL008-naming-hygiene
         actual    default export name "tripo_output (1).glb"
         expected  a name that describes the asset, using only letters, digits, _ and -
         fix       Rename the file after what it depicts, e.g. "WoodenCrate.glb", and update references to it.
  warn   AL008-naming-hygiene
         actual    default object names "mesh_0"
         expected  nodes and meshes named after what they are
         fix       Rename the objects and their mesh data before exporting; engines use these names for the imported assets.

textures/Grass.png
  error  AL006-texture-budget
         actual    4096 x 4096 px
         expected  <= 2048 px on the longest edge
         fix       Resize to 2048 x 2048 px or smaller.

textures/rock wall.png
  warn   AL006-texture-budget
         actual    300 x 201 px is not a power of two
         expected  power-of-two width and height
         fix       Resize to 256 x 256 px so mipmaps and GPU compression work.
  warn   AL008-naming-hygiene
         actual    file name "rock wall.png"
         expected  only letters, digits, _ and -
         fix       Rename the file to "rock_wall.png" and update references to it.

FAIL  6 errors, 5 warnings in 9 files (preset webgl)
```

[`examples/broken-game`](examples/broken-game) is a tiny CC0 game folder with nine assets, eight of them broken. It is in the repository, not in the npm package, so clone the repository to try it:

```sh
git clone https://github.com/noeldelisle/assetlint.git && cd assetlint
npm ci && npm run build
npx assetlint ./examples/broken-game
```

To lint your own assets, run `npx assetlint ./assets` in your project. No account and no engine install. Linting never uses the network. Node 20 or later.

## GitHub Action

```yaml
name: Assets
on: [push, pull_request]

permissions:
  contents: read
  security-events: write # only for upload-sarif

jobs:
  assetlint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: noeldelisle/assetlint@v0
        with:
          path: assets
          preset: webgl
          upload-sarif: true
```

| Input | Default | Meaning |
| --- | --- | --- |
| `path` | `.` | File or folder to lint. Put several on separate lines. |
| `preset` | `webgl` | Same as `--preset` |
| `pack` | none | `unity`, `unreal` or both separated by a comma |
| `strict` | `false` | Fail on warnings too |
| `format` | `terminal` | Format of the report in the job log |
| `sarif-file` | none | Also write a SARIF report to this path |
| `upload-sarif` | `false` | Upload the SARIF report to GitHub code scanning |

Outputs: `exit-code`, `files`, `errors`, `warnings` and `sarif-file`. The step fails when the exit code is not 0; add `continue-on-error: true` to only report. Code scanning is free on public repositories and needs GitHub Code Security on private ones.

The action builds assetlint from the ref you pin instead of downloading it from npm, so the code that runs is exactly that ref. This adds an `npm ci` and a build to the job.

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
| `--format <name>` | `terminal` (default), `json`, `md`, `sarif` |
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

`--format sarif` prints SARIF 2.1.0 for GitHub code scanning and other viewers. Its paths are relative to the working directory, so run it from the repository root:

```sh
npx assetlint ./assets --format sarif > assetlint.sarif
```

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

Other asset formats in a folder (`.fbx`, `.obj`, `.blend`, `.usd`, ...) are listed as **not checked**. Export them as `.glb` to lint them. Audio (`.wav`, `.ogg`, `.mp3`) is not checked yet either.

## Rules

### Universal

| Rule | Severity | Catches |
| --- | --- | --- |
| `AL001-triangle-budget` | error | More triangles drawn than the preset allows, instances included |
| `AL002-scale-bounds` | error / warn | 100x unit mismatches, unapplied node scale, NaN positions. Unapplied scale is a warning while the final size is within bounds. |
| `AL003-pivot-origin` | warn | Pivot far from both base and center |
| `AL004-normals-winding` | error / info | Missing, NaN or zero normals; inside-out faces. Zero normals on faces with no area are only noted. |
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
| `UE003-collision-prefixes` | error / warn | `UCX_`/`UBX_`/`USP_`/`UCP_` hulls that match no mesh, are misspelled or carry materials |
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
