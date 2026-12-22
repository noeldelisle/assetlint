export { createAssetGuard, AssetGuardError } from "./sdk/asset-guard.js";
export type {
  AssetGuard,
  AssetGuardOptions,
  AssetMeta,
  GuardMode,
  GuardResult,
  TargetEngine,
} from "./sdk/asset-guard.js";

export { exitCodeFor, lintPath, version } from "./core/engine.js";
export type { LintOptions } from "./core/engine.js";
export { loadConfigFile } from "./core/config.js";
export type { AssetlintConfig, Budgets, Preset } from "./core/config.js";
export { AssetlintUsageError } from "./core/errors.js";
export { appendEvents, eventsFor } from "./core/events.js";
export type { AssetEvent, EventSource } from "./core/events.js";
export { getPreset, listPresets } from "./presets/index.js";
export { formatReport } from "./reporters/index.js";
export type { FormatOptions, ReportFormat } from "./reporters/index.js";
export { builtinRules } from "./rules/index.js";
export { runMcpServer } from "./mcp/server.js";
export type { McpServerOptions } from "./mcp/server.js";

// Extension points for custom loaders and rules.
export { summarizeScene } from "./core/geometry.js";
export type { AssetLoader } from "./loaders/types.js";
export type { Rule, RuleContext, RuleFinding } from "./rules/types.js";
export type * from "./core/types.js";
