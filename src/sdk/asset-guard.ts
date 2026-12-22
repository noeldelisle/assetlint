import { basename } from "node:path";
import { lintModel, lintPath, isBlocking, LOAD_RULE_ID, version, type LintOptions } from "../core/engine.js";
import { AssetlintUsageError, errorMessage } from "../core/errors.js";
import { appendEvents, eventsFor, type EventName } from "../core/events.js";
import { cleanText, plural } from "../core/text.js";
import type { AssetModel, PackName, PresetName, Report, Status, Vec3 } from "../core/types.js";
import { DEFAULT_PRESET, getPreset } from "../presets/index.js";

/**
 * - `observe`: lint and return the result; never log, never block.
 * - `warn`: as observe, and log problems.
 * - `enforce`: refuse assets that fail (or that warn, under `strict`).
 */
export type GuardMode = "observe" | "warn" | "enforce";
export type TargetEngine = "unity" | "unreal" | "blender" | "webgl" | "gltf";

export interface AssetGuardOptions extends LintOptions {
  mode?: GuardMode;
  /** Path of the NDJSON event log. Off when omitted. */
  eventLog?: string;
  provider?: string;
  agent?: string;
  logger?: { warn(message: string): void };
}

/** A description of an asset, for registries that know the numbers but not (yet) the file. */
export interface AssetMeta {
  /** If set, the file is linted and the other fields are ignored. */
  path?: string;
  /** Asset file name, e.g. `SM_Crate.glb`. Required without `path`. */
  name?: string;
  kind?: "model" | "texture";
  fileBytes?: number;
  triangles?: number;
  materials?: number;
  drawCalls?: number;
  bones?: number;
  sizeMeters?: Vec3;
  textures?: { name: string; width: number; height: number; format?: string }[];
}

export interface GuardResult {
  /** The asset is clean enough: no errors, and no warnings under `strict`. */
  ok: boolean;
  /** Whether to go ahead. Always true outside `enforce`. */
  allowed: boolean;
  mode: GuardMode;
  status: Status;
  /** `metadata` means only declared numbers were checked, not geometry or pixels. */
  verified: "file" | "metadata";
  /** One-paragraph outcome to hand back to an agent. */
  message: string;
  /** `[file] rule: instruction`, errors first. */
  fixHints: string[];
  report: Report;
}

/** Thrown by `registerAsset` in `enforce` mode, so a bad asset cannot slip past a boot sequence. */
export class AssetGuardError extends Error {
  override name = "AssetGuardError";
  constructor(readonly result: GuardResult) {
    super(result.message);
  }
}

export interface AssetGuard {
  readonly mode: GuardMode;
  /** Boot gate. In `enforce` mode a rejected asset throws `AssetGuardError`. */
  registerAsset(asset: string | AssetMeta): Promise<GuardResult>;
  /** Runtime gate before an engine import. Never throws for a bad or missing asset; check `allowed`. */
  beforeImport(request: { file: string; targetEngine?: TargetEngine; preset?: PresetName }): Promise<GuardResult>;
  /** Runtime gate before a build. Never throws for bad or missing assets; check `allowed`. */
  beforeBuild(request: { dir: string; preset?: PresetName }): Promise<GuardResult>;
}

export function createAssetGuard(options: AssetGuardOptions = {}): AssetGuard {
  const { mode = "warn", eventLog, provider, agent, logger = console, ...lint } = options;
  if (!["observe", "warn", "enforce"].includes(mode)) throw new AssetlintUsageError(`Unknown guard mode "${mode}".`);
  // Surface bad options at construction, not on the first asset.
  lintModel(modelFromMeta({ name: "probe.glb" }), lint);

  async function settle(event: EventName, report: Report, verified: GuardResult["verified"]): Promise<GuardResult> {
    const ok = !isBlocking(report);
    const allowed = ok || mode !== "enforce";
    const actionable = report.findings
      .filter(({ severity }) => severity !== "info")
      .sort((a, b) => Number(a.severity !== "error") - Number(b.severity !== "error"));
    const { errors, warnings } = report.summary;
    const result: GuardResult = {
      ok,
      allowed,
      mode,
      status: report.status,
      verified,
      message: actionable.length
        ? `assetlint ${allowed ? "found" : "blocked this:"} ${plural(errors, "error")} and ${plural(warnings, "warning")} (preset ${report.preset}). First: [${actionable[0]!.file}] ${actionable[0]!.ruleId}: ${actionable[0]!.actual}. ${actionable[0]!.fixHint}`
        : `assetlint passed ${plural(report.summary.files, "asset")} (preset ${report.preset}).`,
      fixHints: actionable.map(({ file, ruleId, fixHint }) => `[${file}] ${ruleId}: ${fixHint}`),
      report,
    };
    if (mode !== "observe" && actionable.length) logger.warn(result.message);
    if (eventLog) {
      try {
        await appendEvents(eventLog, eventsFor(report, { event, provider, agent }));
      } catch (error) {
        // Telemetry must never decide whether an asset ships.
        logger.warn(`assetlint could not write ${eventLog}: ${errorMessage(error)}`);
      }
    }
    return result;
  }

  async function lintOrFail(path: string, overrides: LintOptions): Promise<Report> {
    const merged = { ...lint, ...overrides };
    try {
      return await lintPath(path, merged);
    } catch (error) {
      // Options were validated above, so what remains is a path that cannot be read.
      return unreadableReport(path, merged, errorMessage(error));
    }
  }

  return {
    mode,
    async registerAsset(asset) {
      const path = typeof asset === "string" ? asset : asset.path;
      const result = path
        ? await settle("guard.register", await lintOrFail(path, {}), "file")
        : await settle("guard.register", lintModel(modelFromMeta(asset as AssetMeta), lint), "metadata");
      if (!result.allowed) throw new AssetGuardError(result);
      return result;
    },
    async beforeImport({ file, targetEngine, preset }) {
      const overrides = engineOptions(targetEngine, lint);
      if (preset) overrides.preset = getPreset(preset).name;
      return settle("guard.before_import", await lintOrFail(file, overrides), "file");
    },
    async beforeBuild({ dir, preset }) {
      const overrides: LintOptions = preset ? { preset: getPreset(preset).name } : {};
      return settle("guard.before_build", await lintOrFail(dir, overrides), "file");
    },
  };
}

/** Enables the engine's pack, and switches preset only when the configured one is for another engine. */
function engineOptions(target: TargetEngine | undefined, lint: LintOptions): LintOptions {
  if (target === "webgl" || target === "gltf") return lint.preset ? {} : { preset: "webgl" };
  if (target !== "unity" && target !== "unreal") return {};
  const packs: PackName[] = [...new Set([...(lint.packs ?? []), target])];
  const configured = lint.preset && getPreset(lint.preset).engine;
  // An explicit webgl preset with a Unity target is a Unity WebGL build.
  const fits = configured === target || (target === "unity" && configured === "webgl");
  return { packs, preset: fits ? lint.preset! : target === "unity" ? "unity-pc" : "unreal-nanite" };
}

function modelFromMeta(meta: AssetMeta): AssetModel {
  const { name, fileBytes, triangles, materials, drawCalls, bones, sizeMeters } = meta;
  if (!name) throw new AssetlintUsageError("registerAsset needs a path, or metadata with a path or a name.");
  const kind = meta.kind ?? "model";
  return {
    kind,
    path: name,
    file: name.replaceAll("\\", "/"),
    ...(fileBytes !== undefined && { fileBytes, totalBytes: fileBytes }),
    dependencies: [],
    textures: (meta.textures ?? []).map((texture) => ({ ...texture, missing: false })),
    ...(kind === "model" && {
      scene: {
        nodes: [],
        meshes: [],
        materials: [],
        skins: [],
        geometryDecoded: false,
        stats: {
          ...(triangles !== undefined && { triangles }),
          ...(materials !== undefined && { materials }),
          ...(drawCalls !== undefined && { drawCalls }),
          ...(bones !== undefined && { bones, skinned: bones > 0 }),
          ...(sizeMeters && { size: sizeMeters }),
        },
      },
    }),
    notes: ["Only declared metadata was checked, not the geometry or image data."],
  };
}

function unreadableReport(path: string, options: LintOptions, reason: string): Report {
  const file = cleanText(basename(path));
  return {
    tool: "assetlint",
    version,
    preset: options.preset ?? DEFAULT_PRESET,
    packs: options.packs ?? [],
    strict: options.strict ?? false,
    status: "fail",
    summary: { files: 1, errors: 1, warnings: 0, infos: 0, skipped: 0 },
    assets: [{ file, kind: "unknown", status: "fail" }],
    findings: [
      {
        file,
        ruleId: LOAD_RULE_ID,
        severity: "error",
        actual: cleanText(reason),
        expected: "an existing, readable file or directory",
        fixHint: "Check the path, and make sure the export finished before the asset is registered.",
      },
    ],
    skipped: [],
  };
}
