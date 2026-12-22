# Contributing to assetlint

```sh
npm install
npm test          # typecheck, build, then vitest
npm run fixtures  # regenerate examples/broken-assets and examples/broken-game
```

Node 20 is the minimum. Check `engines` before adding or upgrading a dependency.

## Pull request tiers

### Tier 1: presets and budgets

For a new target or a better number.

1. Add or edit `src/presets/<name>.json`. The schema is `presetSchema` in `src/core/config.ts`.
2. For a new preset, register it in `src/presets/index.ts` and add its name to `PresetName` in `src/core/types.ts`.
3. Say where the numbers come from in the PR: a platform guideline or a profiling result.

The test suite lints a known-good crate against every preset, so a new one is covered as soon as it is registered.

### Tier 2: rules and packs

Universal rules live in `src/rules/universal.ts`, engine rules in `src/packs/<engine>/index.ts`.

```ts
const example: Rule = {
  id: "UE007-short-slug", // code + slug; never reuse or renumber a code
  pack: "unreal",
  severity: "warn",
  description: "One sentence on what is wrong.",
  check: sceneCheck((scene, { budgets, preset }) => []),
};
```

- Rules read an `AssetModel` and return findings. They do no I/O and never mutate the model.
- Use `error` only if the asset will be visibly broken or rejected. Use `info` when it may be fine.
- If the data a rule needs is undefined, return nothing. Do not guess.
- `fixHint` is an instruction an artist or agent can follow without reading docs: the action first, exact values where known, the Blender or engine command if there is one. Make sure following it does not trip another rule.
- Return one finding per problem per file, and list the affected objects with `listNames`.
- Test a failing case, a passing case, and the nearest thing that must not be flagged.

For a new pack, also extend `PackName`, the `packs` enum in `src/core/config.ts` and `src/mcp/server.ts`, and `collectPack` in `src/cli.ts`.

### Tier 3: loaders

Wanted: `.fbx`, `.obj`, `.usd`, `.udatasmith`, audio, and a `.uasset` exporter using Unreal Editor Python.

Implement `AssetLoader` from `src/loaders/types.ts`, add it to `builtinLoaders`, and remove the extension from the unsupported list in the same file.

- Fill in nodes, meshes, materials and skins in **meters, Y-up, counter-clockwise winding**, then call `summarizeScene` for bounds and budget numbers.
- Throw on unreadable files; the engine turns that into `AL000`.
- Put anything you could not verify in `notes`, so a partial check never looks like a clean pass.
- Treat files as hostile: no network, no code execution, no reading devices or pipes.
- Please open an issue before adding a native or large dependency.

## Fixtures: synthetic and under 50 KB

Never commit real, purchased or AI-generated art. Its license is unclear and it bloats the repo.

- Build fixtures in code with `ModelBuilder`, `box`, `grid` and `png` from `scripts/fixtures.ts`.
- Prefer building them inside the test. Add one to `brokenAssets` only if it is a useful demo, then run `npm run fixtures` and add it to `intent` in `tests/cli.test.ts`.
- `examples/broken-assets` must stay **under 50 KB in total**. A test enforces this.
- `examples/broken-game` is the CC0 demo folder in the README, capped at 100 KB. If a change alters its findings, update `brokenGame`, its README, the test in `tests/cli.test.ts` and the output in the main README.

## Releasing

1. Set the version in `package.json` and merge to `main`.
2. Push a matching tag, e.g. `v0.1.0`. `.github/workflows/publish.yml` tests and publishes it to npm with provenance, which requires a public repository.
3. Move the major tag that action users pin: `git tag -f v0 && git push -f origin v0`.

The first release needs an `NPM_TOKEN` repository secret. After that, configure this repository as a trusted publisher on npmjs.com and delete the secret.
