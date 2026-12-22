import type { Budgets, Preset } from "../core/config.js";
import type { AssetModel, Finding, PackName, SceneInfo, Severity } from "../core/types.js";

export interface RuleContext {
  preset: Preset;
  /** The preset's budgets with config overrides applied. */
  budgets: Budgets;
  /** Absolute paths linted in their own right in this run, to avoid reporting a texture twice. */
  linted: ReadonlySet<string>;
}

/** What a rule returns; the engine adds file, ruleId and the default severity. */
export type RuleFinding = Pick<Finding, "actual" | "expected" | "fixHint"> & { severity?: Severity };

export interface FolderTotals {
  bytes: number;
  files: number;
}

export interface Rule {
  /** Stable code plus slug, e.g. `AL001-triangle-budget`. */
  id: string;
  /** Default severity, used when a finding does not set its own. */
  severity: Severity;
  description: string;
  /** Rules in a pack only run when that pack is enabled. */
  pack?: PackName;
  check?(asset: AssetModel, ctx: RuleContext): RuleFinding[];
  /** Runs once per linted directory. */
  checkFolder?(totals: FolderTotals, ctx: RuleContext): RuleFinding[];
}

/** A check that only applies to assets with a scene. */
export function sceneCheck(
  check: (scene: SceneInfo, ctx: RuleContext, asset: AssetModel) => RuleFinding[],
): NonNullable<Rule["check"]> {
  return (asset, ctx) => (asset.scene ? check(asset.scene, ctx, asset) : []);
}
